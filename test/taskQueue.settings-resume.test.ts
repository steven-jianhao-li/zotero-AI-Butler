import { expect } from "chai";
import { config } from "../package.json";
import {
  TaskQueueManager,
  TaskStatus,
  type TaskItem,
} from "../src/modules/taskQueue";

type DeletedTask = {
  key: string;
  itemId: number;
  taskType: "summary" | "deepRead";
  deletedAt: string;
};

type QueueFixture = {
  tasks: Map<string, TaskItem>;
  deletedFixedTasks: Map<string, DeletedTask>;
  clearedDeletedFixedTaskKeys: Set<string>;
  batchSize: number;
  maxConcurrency: number;
  executionInterval: number;
  executorTimerId: number | null;
  isRunning: boolean;
  loadSettings(): void;
  reloadSettings(): void;
  resumePendingTasks(): boolean;
  start(): void;
  executeNextBatch(): Promise<void>;
};

const batchSizePref = `${config.prefsPrefix}.batchSize`;
const batchIntervalPref = `${config.prefsPrefix}.batchInterval`;

function task(
  itemId: number,
  status: TaskStatus,
  taskType: "summary" | "deepRead" = "summary",
): TaskItem {
  return {
    id: `${taskType}-${itemId}`,
    itemId,
    title: `Paper ${itemId}`,
    status,
    progress: status === TaskStatus.COMPLETED ? 100 : 0,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    retryCount: 0,
    maxRetries: 3,
    taskType,
  };
}

function createQueueFixture(): QueueFixture {
  return Object.assign(Object.create(TaskQueueManager.prototype), {
    tasks: new Map<string, TaskItem>(),
    deletedFixedTasks: new Map<string, DeletedTask>(),
    clearedDeletedFixedTaskKeys: new Set<string>(),
    batchSize: 1,
    maxConcurrency: 1,
    executionInterval: 60000,
    executorTimerId: null,
    isRunning: false,
    start() {
      this.isRunning = true;
    },
    async executeNextBatch() {},
  }) as QueueFixture;
}

describe("TaskQueue settings reload and startup resume (#467)", function () {
  const globals = globalThis as unknown as Record<string, unknown>;
  let previousZotero: unknown;
  let originalSetInterval: typeof globalThis.setInterval;
  let originalClearInterval: typeof globalThis.clearInterval;
  let prefs: Map<string, unknown>;
  let timerIds: number;
  let intervalCalls: Array<{ handler: () => void; delay: number }>;
  let clearedTimerIds: number[];

  beforeEach(function () {
    previousZotero = globals.Zotero;
    prefs = new Map();
    globals.Zotero = {
      Prefs: {
        get(key: string) {
          return prefs.get(key);
        },
        set(key: string, value: unknown) {
          prefs.set(key, value);
        },
        clear(key: string) {
          prefs.delete(key);
        },
      },
    };

    originalSetInterval = globalThis.setInterval;
    originalClearInterval = globalThis.clearInterval;
    timerIds = 0;
    intervalCalls = [];
    clearedTimerIds = [];
    globalThis.setInterval = ((handler: () => void, delay: number) => {
      intervalCalls.push({ handler, delay });
      return ++timerIds;
    }) as unknown as typeof globalThis.setInterval;
    globalThis.clearInterval = ((id: number) => {
      clearedTimerIds.push(id);
    }) as unknown as typeof globalThis.clearInterval;
  });

  afterEach(function () {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    globals.Zotero = previousZotero;
  });

  it("reloads batch size and interval from preferences", function () {
    const manager = createQueueFixture();
    prefs.set(batchSizePref, "4");
    prefs.set(batchIntervalPref, "5");

    manager.reloadSettings();

    expect(manager.batchSize).to.equal(4);
    expect(manager.maxConcurrency).to.equal(4);
    expect(manager.executionInterval).to.equal(5000);
    expect(intervalCalls).to.have.length(0);
  });

  it("falls back to one task and 60 seconds for invalid or zero values", function () {
    const manager = createQueueFixture();
    manager.batchSize = 8;
    manager.executionInterval = 1000;

    prefs.set(batchSizePref, "not-a-number");
    prefs.set(batchIntervalPref, "0");
    manager.reloadSettings();

    expect(manager.batchSize).to.equal(1);
    expect(manager.maxConcurrency).to.equal(1);
    expect(manager.executionInterval).to.equal(60000);

    prefs.set(batchSizePref, "0");
    prefs.set(batchIntervalPref, "invalid");
    manager.reloadSettings();

    expect(manager.batchSize).to.equal(1);
    expect(manager.executionInterval).to.equal(60000);
  });

  it("rebuilds the timer only while running and only when the interval changes", function () {
    const manager = createQueueFixture();
    manager.isRunning = true;
    manager.executorTimerId = 7;
    prefs.set(batchSizePref, "3");
    prefs.set(batchIntervalPref, "60");

    manager.reloadSettings();

    expect(manager.batchSize).to.equal(3);
    expect(manager.executionInterval).to.equal(60000);
    expect(intervalCalls).to.have.length(0);
    expect(clearedTimerIds).to.have.length(0);
    expect(manager.executorTimerId).to.equal(7);

    prefs.set(batchIntervalPref, "5");
    manager.reloadSettings();

    expect(manager.executionInterval).to.equal(5000);
    expect(clearedTimerIds).to.deep.equal([7]);
    expect(intervalCalls).to.have.length(1);
    expect(intervalCalls[0].delay).to.equal(5000);
    expect(manager.executorTimerId).to.equal(1);

    manager.isRunning = false;
    prefs.set(batchIntervalPref, "10");
    manager.reloadSettings();

    expect(manager.executionInterval).to.equal(10000);
    expect(intervalCalls).to.have.length(1);
    expect(clearedTimerIds).to.deep.equal([7]);
  });

  it("starts the executor when a pending task exists at startup", function () {
    const manager = createQueueFixture();
    let starts = 0;
    let batches = 0;
    manager.start = () => {
      starts++;
      manager.isRunning = true;
    };
    manager.executeNextBatch = async () => {
      batches++;
    };
    manager.tasks.set("summary-1", task(1, TaskStatus.PENDING));

    const restored = manager.resumePendingTasks();

    expect(restored).to.equal(true);
    expect(starts).to.equal(1);
    expect(batches).to.equal(0);
    expect(manager.isRunning).to.equal(true);
  });

  it("does not start the executor when only completed tasks exist", function () {
    const manager = createQueueFixture();
    let starts = 0;
    manager.start = () => {
      starts++;
      manager.isRunning = true;
    };
    manager.tasks.set("summary-1", task(1, TaskStatus.COMPLETED));

    expect(manager.resumePendingTasks()).to.equal(false);
    expect(starts).to.equal(0);
    expect(manager.isRunning).to.equal(false);
  });

  it("ignores pending tasks that the user deleted", function () {
    const manager = createQueueFixture();
    let starts = 0;
    manager.start = () => {
      starts++;
      manager.isRunning = true;
    };
    manager.tasks.set("summary-1", task(1, TaskStatus.PENDING));
    manager.deletedFixedTasks.set("1:summary", {
      key: "1:summary",
      itemId: 1,
      taskType: "summary",
      deletedAt: "2026-01-01T00:00:00Z",
    });

    expect(manager.resumePendingTasks()).to.equal(false);
    expect(starts).to.equal(0);
  });

  it("does not start twice when the executor is already running", function () {
    const manager = createQueueFixture();
    let starts = 0;
    manager.isRunning = true;
    manager.start = () => {
      starts++;
    };
    manager.tasks.set("summary-1", task(1, TaskStatus.PENDING));

    expect(manager.resumePendingTasks()).to.equal(false);
    expect(starts).to.equal(0);
  });
});
