import { test, expect } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LITE_PROMPT_LIMIT } from "@ludens/protocol/app-rpc";
import { LiteTasks, parseLiteInput, liteMedia } from "../src/server/lite-tasks.ts";
import { handleHttpRequest } from "../src/server/http-routes.ts";
import { mintMediaTicket } from "../src/server/media-ticket.ts";
import type { RpcRouterContext } from "../src/server/rpc-router.ts";

const input = {url:"http://localhost:5173",portrait:true,seconds:1,model:"provider/vision"};

test("Lite only accepts bounded durations and web URLs without credentials", () => {
  expect(parseLiteInput(input).url).toBe(input.url + "/");
  for (const patch of [{url:"file:///etc/"},{url:"https://a:b@example.com/"},{seconds:0},{seconds:1.2},
    {seconds:86401},{portrait:2},{model:""},{effort:"unknown"},{serviceTier:"free"}]) {
    expect(() => parseLiteInput({...input,...patch})).toThrow();
  }
});

test("app tasks only accept opaque selections and never inherit browser parameters", () => {
  const target = { ...input, mode: "app", app: { id: crypto.randomUUID(), name: "Game" } };
  expect(parseLiteInput(target)).toMatchObject({ mode: "app", app: target.app, url: "", portrait: false });
  for (const kind of ["edge-tab", "edge-window", "browser-window"] as const) {
    const app = { ...target.app, kind };
    expect(parseLiteInput({ ...target, app: { ...app, secret: "never persist" } }).app).toEqual(app);
  }
  expect(parseLiteInput({ ...target, app: { ...target.app, kind: "unknown" } }).app).toEqual(target.app);
  for (const app of [null, {id:"123:456",name:"Game"}, {id:"/Applications/Game.app",name:"Game"},
    {id:target.app.id,name:""}, {id:target.app.id,name:"Game\nOther"}]) {
    expect(() => parseLiteInput({...target, app})).toThrow();
  }
  expect(() => parseLiteInput({...input, mode:"unknown"})).toThrow();
});

test("Lite preserves multiline guidance, omits blanks and rejects invalid prompts", () => {
  expect(parseLiteInput({...input, prompt:"  \n " })).toEqual(parseLiteInput(input));
  expect(parseLiteInput({...input, prompt:"  手动缠花\n换色  " }).prompt).toBe("手动缠花\n换色");
  const max = "绕".repeat(LITE_PROMPT_LIMIT);
  expect(parseLiteInput({...input, prompt:max}).prompt).toBe(max);
  for (const prompt of [max+"线",42,{},null,"a\0b"]) {
    expect(() => parseLiteInput({...input, prompt})).toThrow("游玩提示");
  }
});

async function fixture(check: (expired?: boolean) => boolean = () => true, compact: "ready" | "empty" | "error" = "ready") {
  const home = await mkdtemp(join(tmpdir(),"lite-jobs-"));
  const ctx = {home, worker:{ async call() {
    return {models:[{authenticated:true,fullId:input.model,supportedEfforts:["low"],supportedServiceTiers:["priority"]}]};
  }}} as unknown as RpcRouterContext;
  const events: string[] = [];
  const running = Promise.withResolvers<void>();
  let onError: (e: Error) => void = () => {};
  let visibility: ((paused: boolean) => void) | undefined;
  const tasks = new LiteTasks(ctx, {
    async prepareLiteWorkspace() {
      return {
        project:"one",sessionId:"one",
        async start(seconds) { events.push("start " + seconds); running.resolve(); },
        async pause() { events.push("pause"); },
        async resume(seconds) { events.push("resume " + seconds); },
        async stop() { events.push("stop"); },
        async isRunning(expired) { return check(expired); },
      };
    },
    async startLiteRecording({output,onError:fail,onPauseChange}) {
      visibility = onPauseChange;
      events.push("record");
      onError = fail;
      return {
        hasSound: false,
        async stop() { events.push("finish"); await writeFile(output, "12345678"); },
        async exportCompact(destination) {
          if (compact === "error") throw new Error("compact failed");
          if (compact === "empty") return false;
          await writeFile(destination, "compact");
          return true;
        },
      };
    },
  });
  return { home,ctx,tasks,events,running:running.promise,fail:()=>onError(new Error("encoder failed")),
    visibility: (paused: boolean) => visibility!(paused),
    async close(){ await tasks.shutdown(); await rm(home,{recursive:true,force:true}); } };
}

test("Lite suspends both clocks, resumes the remainder and can stop while hidden", async () => {
  const f = await fixture();
  try {
    const task = await f.tasks.start({...input, mode:"app", app:{id:crypto.randomUUID(),name:"Test"}});
    await f.running;
    await Bun.sleep(80);
    f.visibility(true);
    f.visibility(true);
    await Bun.sleep(1050);
    expect(task.status).toBe("running");
    expect(f.events.filter(e => e === "pause")).toHaveLength(1);
    f.visibility(false);
    await Bun.sleep(60);
    expect(task.pausedMs).toBeGreaterThanOrEqual(1000);
    const seconds = Number(f.events.find(e => e.startsWith("resume "))?.split(" ")[1]);
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThan(1);
    f.visibility(true);
    await f.tasks.stop(task.id);
    await f.tasks.shutdown();
    expect(task).toMatchObject({status:"stopped", recorded:true});
    expect(task.pausedAt).toBeUndefined();
  } finally { await f.close(); }
});

test("Lite verifies model progress at the deadline and retains a failed recording", async () => {
  const f = await fixture(expired => {
    if (expired) throw new Error("未收到模型响应");
    return true;
  });
  try {
    const task = await f.tasks.start({...input, effort:"low", serviceTier:"priority"});
    await f.running;
    for (let i=0; i<80 && task.status!=="failed"; i++) await Bun.sleep(25);
    expect(task).toMatchObject({status:"failed", error:"未收到模型响应", recorded:true, effort:"low", serviceTier:"priority"});
  } finally { await f.close(); }
});

test("Lite rejects unsupported model options before creating a browser", async () => {
  const f = await fixture();
  try {
    for (const settings of [{effort:"high"}, {serviceTier:"ultrafast"}]) {
      const task = await f.tasks.start({...input, ...settings});
      for (let i=0; i<40 && task.status!=="failed"; i++) await Bun.sleep(20);
      expect(task.error).toContain("不支持");
    }
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("Lite timer finishes independently of the client, preserves history, serves authenticated MP4 ranges", async () => {
  const f = await fixture();
  try {
    const task = await f.tasks.start({...input, prompt:"  先看一圈的效果，再换色。  "});
    expect(task.prompt).toBe("先看一圈的效果，再换色。");
    await f.running;
    for (let i=0; i<80 && task.status!=="completed"; i++) await Bun.sleep(25);
    expect(task).toMatchObject({status:"completed",recorded:true,compactRecorded:true,hasSound:false});
    expect(f.events).toEqual(["record","start 1","finish","stop"]);
    await f.tasks.shutdown();
    expect((await new LiteTasks(f.ctx).list())[0]).toEqual(task);
    await expect(liteMedia(f.home,"../tasks")).rejects.toThrow();
    await expect(liteMedia(f.home,task.id+"-compact-compact")).rejects.toThrow();
    const ctx = {...f.ctx,pid:1,mediaSecret:Buffer.alloc(32),authMode:"token" as const,trustedOrigins:new Set<string>()};
    const url = new URL("http://localhost/media?kind=lite&download=1&id=" + task.id);
    expect((await handleHttpRequest(new Request(url),url,ctx)).status).toBe(401);
    url.searchParams.set("mt",mintMediaTicket(ctx.mediaSecret).ticket);
    const res = await handleHttpRequest(new Request(url,{headers:{Range:"bytes=2-4"}}),url,ctx);
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Content-Disposition")).toContain(task.id+".mp4");
    expect(await res.text()).toBe("345");
    url.searchParams.set("id", task.id + "-compact");
    const short = await handleHttpRequest(new Request(url,{headers:{Range:"bytes=1-3"}}),url,ctx);
    expect(short.status).toBe(206);
    expect(short.headers.get("Content-Disposition")).toContain(task.id+"-compact.mp4");
    expect(await short.text()).toBe("omp");
  } finally {await f.close();}
});

for (const compact of ["empty", "error"] as const) {
  test("the original survives compact export " + compact, async () => {
    const f = await fixture(undefined, compact);
    try {
      const task = await f.tasks.start(input);
      await f.running;
      await f.tasks.stop(task.id);
      await f.tasks.shutdown();
      expect(task).toMatchObject({status:"stopped", recorded:true, compactRecorded:false});
      expect(task.compactError).toBe(compact === "error" ? "compact failed" : undefined);
      expect((await new LiteTasks(f.ctx).list())[0]).toEqual(task);
      await expect(liteMedia(f.home, task.id+"-compact")).rejects.toThrow();
    } finally { await f.close(); }
  });
}

for (const mode of ["stop","error","cancel"] as const) {
  test("Lite releases browser and recorder on " + mode, async () => {
    const f = await fixture();
    try {
      const task = await f.tasks.start({...input,seconds:600});
      if (mode!=="cancel") {await f.running; await Bun.sleep(15);}
      if (mode==="error") f.fail();
      else await f.tasks.stop(task.id);
      await f.tasks.shutdown();
      expect(task.status).toBe(mode==="error"?"failed":"stopped");
      if (mode==="error") expect(task.error).toBe("encoder failed");
      expect(f.events).toEqual(mode==="cancel"?[]:["record","start 600","finish","stop"]);
    } finally {await f.close();}
  });
}
