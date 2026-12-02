// Times a scan of a real folder: duration, peak RSS, event-loop delay.
// Usage: node scripts/bench.js [folder]   (default: the home folder)
process.env.UV_THREADPOOL_SIZE ??= '16'; // before the first fs call

const { realpath } = await import('node:fs/promises');
const { homedir } = await import('node:os');
const { monitorEventLoopDelay } = await import('node:perf_hooks');
const { skipDataless } = await import("../src/dataless.js");
if (!await skipDataless()) console.error("warning: dataless placeholders may hang the scan (run with --experimental-ffi)");
const { Scan } = await import('../src/scan.js');

const root = await realpath(process.argv[2] ?? homedir());
const scan = new Scan(root);
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let peak = 0;
const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
const log = setInterval(() => {
  const s = scan.snapshot();
  console.error(`${(s.elapsed / 1000).toFixed(0)}s ${(s.bytes / 1e9).toFixed(1)} GB ${s.files} files ${s.dirs} dirs top ${s.topDone}/${s.top} rss ${(process.memoryUsage().rss / 2 ** 20).toFixed(0)} MiB · ${s.current}`);
}, 2000);
const t0 = performance.now();
await scan.run();
const ms = performance.now() - t0;
clearInterval(timer);
clearInterval(log);
loop.disable();
peak = Math.max(peak, process.memoryUsage().rss);

const s = scan.snapshot();
const mb = (n) => (n / 2 ** 20).toFixed(0) + ' MiB';
console.log(JSON.stringify({
  root,
  walker: scan.walker,
  seconds: +(ms / 1000).toFixed(2),
  kib: Math.ceil(s.bytes / 1024),
  gb: +(s.bytes / 1e9).toFixed(2),
  files: s.files,
  dirs: s.dirs,
  errors: s.errors,
  peakRss: mb(peak),
  heapUsed: mb(process.memoryUsage().heapUsed),
  loopDelayMs: { p50: +(loop.percentile(50) / 1e6).toFixed(1), p99: +(loop.percentile(99) / 1e6).toFixed(1), max: +(loop.max / 1e6).toFixed(1) },
}, null, 2));
