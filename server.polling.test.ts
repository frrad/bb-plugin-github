import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const fake = vi.hoisted(() => ({
  calls: [] as string[][],
  failedRepos: new Set<string>(),
  latency: 0,
}));

vi.mock("@get-bb/plugin-sdk/process", () => ({
  experimental_execHostFileCallback(
    file: string,
    args: string[],
    _options: object,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) {
    if (file !== "gh") throw new Error(`Unexpected executable: ${file}`);
    fake.calls.push(args);
    const list = args[1] === "graphql";
    const failed =
      list &&
      fake.failedRepos.has(
        `owner/${args.find((arg) => arg.startsWith("name="))?.slice(5)}`,
      );
    const finish = () =>
      callback(
        failed ? new Error("offline") : null,
        JSON.stringify({
          data: {
            repository: {
              hasIssuesEnabled: true,
              openIssues: { nodes: [] },
              closedIssues: { nodes: [] },
              openPrs: {
                pageInfo: {
                  hasNextPage: false,
                  endCursor: null,
                },
                nodes: [],
              },
              closedPrs: { nodes: [] },
            },
          },
        }),
        "",
      );
    if (list && fake.latency) setTimeout(finish, fake.latency);
    else finish();
  },
}));

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
const lists = () => fake.calls.filter((args) => args[1] === "graphql");

beforeEach(() => {
  vi.useFakeTimers();
  fake.calls = [];
  fake.failedRepos.clear();
  fake.latency = 0;
});

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
  vi.useRealTimers();
});

async function start(count: number) {
  const host = createFakePluginHost({
    pluginId: "github-fred",
    settings: {
      extraRepos: Array.from(
        { length: count },
        (_, i) => `owner/repo-${i}`,
      ).join(","),
    },
    sdk: { projects: { list: async () => [] } },
  });
  hosts.push(host);
  await plugin(host.bb);
  const service = host.harness.runService("sync");
  await vi.advanceTimersByTimeAsync(0);
  return { ...host, ...service };
}

it.each([0, 1, 34])(
  "waits fifteen minutes between sweeps for %i repos",
  async (count) => {
    const { controller, done } = await start(count);
    expect(lists()).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
    expect(lists()).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(lists()).toHaveLength(2 * count);
    expect(fake.calls.filter((args) => args[0] === "auth")).toHaveLength(3);
    controller.abort();
    await done;
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("uses one bounded GraphQL request for each repository", async () => {
  await start(2);
  expect(lists()).toHaveLength(2);
  for (const [i, args] of lists().entries()) {
    expect(args.slice(0, 4)).toEqual([
      "api",
      "graphql",
      "--hostname",
      "github.com",
    ]);
    expect(args).toContain("owner=owner");
    expect(args).toContain(`name=repo-${i}`);
    expect(args).not.toContain("--paginate");
    const query = args.find((arg) => arg.startsWith("query="))!;
    expect(query).toContain("openIssues: issues(first: 100, states: [OPEN]");
    expect(query).toContain("closedIssues: issues(first: 50, states: [CLOSED]");
    expect(query).toContain("openPrs: pullRequests(first: 50, states: [OPEN]");
    expect(query).toContain(
      "closedPrs: pullRequests(first: 30, states: [CLOSED, MERGED]",
    );
    expect(
      query.match(/orderBy: {field: CREATED_AT, direction: DESC}/g),
    ).toHaveLength(4);
    expect(query).toContain("labels(first: 100)");
    expect(query).toContain("assignees(first: 100)");
  }
});

it("allows immediate RPC and CLI refresh during the background wait", async () => {
  const { harness } = await start(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await harness.callRpc("refresh")).toEqual({ repos: 1, items: 0 });
  expect(lists()).toHaveLength(2);
  expect((await harness.runCli(["sync"])).exitCode).toBe(0);
  expect(lists()).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(14 * 60_000 - 1);
  expect(lists()).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(lists()).toHaveLength(4);
});

it("measures the background wait from completion of the parallel sweep", async () => {
  fake.latency = 1000;
  await start(2);
  expect(lists()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1000);
  fake.latency = 0;
  await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
  expect(lists()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(lists()).toHaveLength(4);
});

it("fetches two repositories concurrently, reports progress, and shares an active sweep", async () => {
  fake.latency = 1000;
  fake.failedRepos.add("owner/repo-1");
  const { harness } = await start(5);
  expect(lists()).toHaveLength(2);
  expect(await harness.callRpc("syncProgress")).toEqual({
    running: true,
    completed: 0,
    total: 5,
    failed: 0,
  });
  const manual = harness.callRpc("refresh");
  await vi.advanceTimersByTimeAsync(1000);
  expect(lists()).toHaveLength(4);
  expect(await harness.callRpc("syncProgress")).toEqual({
    running: true,
    completed: 2,
    total: 5,
    failed: 1,
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(lists()).toHaveLength(5);
  expect(await harness.callRpc("syncProgress")).toEqual({
    running: true,
    completed: 4,
    total: 5,
    failed: 1,
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await manual).toEqual({ repos: 5, items: 0 });
  expect(lists()).toHaveLength(5);
  expect(await harness.callRpc("syncProgress")).toEqual({
    running: false,
    completed: 5,
    total: 5,
    failed: 1,
  });
});

it("finishes an in-flight sweep on abort without scheduling another", async () => {
  fake.latency = 1000;
  const { controller, done } = await start(2);
  controller.abort();
  await vi.advanceTimersByTimeAsync(2000);
  await done;
  expect(lists()).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(lists()).toHaveLength(2);
});

it("preserves all-repository failure backoff and resets it after recovery", async () => {
  fake.failedRepos.add("owner/repo-0");
  const { bb } = await start(1);
  let count = 1;
  for (const delay of [30, 60, 120, 240, 300, 300]) {
    await vi.advanceTimersByTimeAsync(delay * 1000 - 1);
    expect(lists()).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    count += 1;
    expect(lists()).toHaveLength(count);
  }
  expect(await bb.storage.kv.get("sync-cursor")).toBeUndefined();
  fake.failedRepos.clear();
  await vi.advanceTimersByTimeAsync(300_000);
  count += 1;
  expect(await bb.storage.kv.get("sync-cursor")).toBeDefined();
  fake.failedRepos.add("owner/repo-0");
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  count += 1;
  expect(lists()).toHaveLength(count);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(lists()).toHaveLength(count + 1);
});

it("uses the normal background wait after a partial repository failure", async () => {
  fake.failedRepos.add("owner/repo-0");
  const { bb } = await start(2);
  expect(await bb.storage.kv.get("sync-cursor")).toBeDefined();
  await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
  expect(lists()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(lists()).toHaveLength(4);
});

function seedItems(
  host: Awaited<ReturnType<typeof start>>,
  counts: Record<string, number>,
) {
  const insert = host.bb.storage
    .database()
    .prepare(
      "INSERT INTO items (repo, number, kind, title, state, author, labels, assignees, url, body, updated_at) VALUES (?, ?, 'issue', '', 'OPEN', '', '[]', '[]', '', '', '')",
    );
  for (const [repo, n] of Object.entries(counts))
    for (let number = 1; number <= n; number++) insert.run(repo, number);
}

it("syncs repositories with the most cached items first", async () => {
  const host = await start(4);
  seedItems(host, { "owner/repo-1": 1, "owner/repo-2": 3 });
  fake.calls = [];
  await host.harness.callRpc("refresh");
  expect(
    lists().map((args) => args.find((arg) => arg.startsWith("name="))),
  ).toEqual(["name=repo-2", "name=repo-1", "name=repo-0", "name=repo-3"]);
});

it("publishes a data change for each repository as it syncs", async () => {
  fake.latency = 1000;
  const host = await start(3);
  await vi.advanceTimersByTimeAsync(2000);
  seedItems(host, { "owner/repo-0": 1, "owner/repo-1": 1, "owner/repo-2": 1 });
  const changes = () =>
    host.harness.realtimeSignals.filter((s) => s.channel === "data-changed");
  const before = changes().length;
  const refresh = host.harness.callRpc("refresh");
  await vi.advanceTimersByTimeAsync(1000);
  expect(changes().map((s) => s.payload)).toEqual([
    ...changes()
      .slice(0, before)
      .map((s) => s.payload),
    { repo: "owner/repo-0" },
    { repo: "owner/repo-1" },
  ]);
  await vi.advanceTimersByTimeAsync(1000);
  await refresh;
  expect(changes()).toHaveLength(before + 3);
  fake.latency = 0;
  await host.harness.callRpc("refresh");
  expect(changes()).toHaveLength(before + 3);
});
