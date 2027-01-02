/**
 * How busy a computer is: processor, memory, disks and graphics cards. This machine is read in
 * process; another is read over SSH with nothing installed on it, by a short script its own shell
 * runs (sh on macOS and Linux, PowerShell on Windows).
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import type { Machine } from "./types.js";

export type Gauges = Pick<Machine, "os" | "version" | "cpu" | "memory" | "disks" | "gpus">;
type Os = NonNullable<Machine["os"]>;

const PROBE_MS = 25_000;

// ---------------------------------------------------------------- running commands

export interface Ran {
  code: number | null;
  out: string;
  err: string;
}

/** Run a program to its end, or kill it after `ms`. Only a program that cannot start rejects. */
export function run(file: string, args: string[], opts: { input?: string; ms: number; env?: NodeJS.ProcessEnv; verbatim?: boolean }): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: opts.env, windowsVerbatimArguments: opts.verbatim });
    let out = "";
    let err = "";
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
      // a grandchild may hold the pipes open; do not wait for it
      child.stdout.destroy();
      child.stderr.destroy();
    }, opts.ms);
    child.stdout.setEncoding("utf8").on("data", (d: string) => out.length < 4_000_000 && (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => err.length < 100_000 && (err += d));
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "");
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(late ? { code: null, out, err: `no answer in ${Math.round(opts.ms / 1000)} s` } : { code, out, err });
    });
  });
}

/** A host as `ssh` takes it. One that starts with a dash would be read as an option. */
export const SSH_HOST = /^[A-Za-z0-9_][A-Za-z0-9_.@:%+-]*$/;

/** Run a command line on another machine, never stopping to ask for a password. */
export function ssh(host: string, command: string, opts: { input?: string; ms: number }): Promise<Ran> {
  if (!SSH_HOST.test(host)) return Promise.reject(new Error(`"${host}" is not a host name`));
  return run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-T", host, command], opts);
}

/** The last thing a failed command said, in one line. */
export function lastLine(r: Ran): string {
  const lines = `${r.err}\n${r.code === 0 ? "" : r.out}`.split("\n").map((l) => l.trim()).filter(Boolean);
  // ssh's own warnings come before what went wrong
  return (lines.filter((l) => !/^(\*\* )?warning/i.test(l)).pop() ?? `ended with ${r.code}`).slice(0, 200);
}

// ---------------------------------------------------------------- the scripts

/** Prints `key<TAB>value` lines. Every part may fail on its own; what it printed still counts. */
export const SH_PROBE = `LC_ALL=C; export LC_ALL
PATH="$PATH:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin"
say() { printf '%s\\t%s\\n' "$1" "$2"; }
case "$(uname -s)" in
Darwin)
  say os macos
  say version "macOS $(sw_vers -productVersion 2>/dev/null)"
  say cores "$(sysctl -n hw.ncpu)"
  say cpuname "$(sysctl -n machdep.cpu.brand_string 2>/dev/null)"
  say cpu "$(top -l 2 -n 0 -s 1 | awk '/^CPU usage/{v=$3+$5} END{print v}')"
  say memtotal "$(sysctl -n hw.memsize)"
  vm_stat | sed 's/^/vm	/'
  df -kP /System/Volumes/Data 2>/dev/null | awk 'NR>1{printf "disk\\t%s\\t%s\\t/\\n", $2, $4}'
  ioreg -r -d 1 -w 0 -c IOAccelerator 2>/dev/null | sed 's/^/ioreg	/'
  ;;
*)
  say os linux
  say version "$( (. /etc/os-release && printf '%s' "$PRETTY_NAME") 2>/dev/null)"
  say cores "$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
  say cpuname "$(sed -n 's/^model name[^:]*: *//p' /proc/cpuinfo | head -n 1)"
  a="$(head -n 1 /proc/stat)"; sleep 1; b="$(head -n 1 /proc/stat)"
  say cpu "$(printf '%s\\n%s\\n' "$a" "$b" | awk '{t=0; for(i=2;i<=9;i++)t+=$i; d=$5+$6; if(NR==1){t0=t;d0=d}else if(t>t0)printf "%.1f", 100*(1-(d-d0)/(t-t0))}')"
  awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{printf "mem\\t%.0f\\t%.0f\\n", (t-a)*1024, t*1024}' /proc/meminfo
  df -kP 2>/dev/null | awk 'NR>1 && $1 ~ /^\\// && $1 !~ /loop/ && $6 !~ /^\\/(boot|snap)/ && !s[$1]++{printf "disk\\t%s\\t%s\\t%s\\n", $2, $4, $6}'
  ;;
esac
command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | sed 's/^/gpu	/'
exit 0
`;

export const PS_PROBE = `$ProgressPreference='SilentlyContinue';$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$t=[char]9
$o=Get-CimInstance Win32_OperatingSystem
$p=@(Get-CimInstance Win32_Processor)
"os\${t}windows"
"version$t"+($o.Caption -replace '^Microsoft ','')
"cores$t"+($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum
"cpuname$t"+$p[0].Name
"cpu$t"+($p|Measure-Object LoadPercentage -Average).Average
"mem$t"+(($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)*1024)+$t+($o.TotalVisibleMemorySize*1024)
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|?{$_.FileSystem -ne 'FAT32'}|%{"disk$t"+[int64]($_.Size/1024)+$t+[int64]($_.FreeSpace/1024)+$t+$_.DeviceID}
if(Get-Command nvidia-smi){nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits|%{"gpu$t$_"}}
`;

const encoded = (script: string) => `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;

// ---------------------------------------------------------------- reading what came back

const num = (s?: string): number | undefined => {
  const n = s === undefined || !s.trim() ? NaN : Number(s.trim().replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
};
const MIB = 1024 * 1024;

/** Lines of `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu`. */
export function parseNvidia(lines: string[]): NonNullable<Gauges["gpus"]> {
  return lines.filter((l) => l.split(",").length >= 5).map((l) => {
    const [name, percent, used, total, celsius] = l.split(",").map((x) => x.trim());
    const u = num(used);
    const t = num(total);
    return { name: name!.replace(/^NVIDIA (GeForce )?/, ""), percent: num(percent), memory: u !== undefined && t ? { used: u * MIB, total: t * MIB } : undefined, celsius: num(celsius) };
  });
}

/** What macOS counts as used memory: apps (less what can be thrown away), wired and compressed. */
export function parseVmStat(out: string): number | undefined {
  const page = num(/page size of (\d+)/.exec(out)?.[1]);
  const of = (name: string) => num(new RegExp(`${name}:\\s+(\\d+)`).exec(out)?.[1]) ?? 0;
  if (!page) return undefined;
  return (of("Anonymous pages") - of("Pages purgeable") + of("Pages wired down") + of("Pages occupied by compressor")) * page;
}

export function parseIoreg(out: string): NonNullable<Gauges["gpus"]> {
  return out
    .split(/\+-o /)
    .map((part) => ({ name: /"model" = "([^"]+)"/.exec(part)?.[1], percent: num(/"Device Utilization %"=(\d+)/.exec(part)?.[1]) }))
    .filter((g): g is { name: string; percent: number } => !!g.name && g.percent !== undefined);
}

export function parseProbe(out: string): Gauges {
  const one = new Map<string, string[]>();
  const many: Record<string, string[]> = { disk: [], gpu: [], vm: [], ioreg: [] };
  for (const line of out.split(/\r?\n/)) {
    const [key, ...rest] = line.split("\t");
    if (!key || !rest.length) continue;
    if (many[key]) many[key]!.push(rest.join("\t"));
    else one.set(key, rest.map((x) => x.trim()));
  }
  const sys = one.get("os")?.[0];
  if (sys !== "macos" && sys !== "linux" && sys !== "windows") throw new Error(`the machine did not answer as expected: ${out.trim().split("\n")[0]?.slice(0, 120) || "nothing came back"}`);
  const percent = num(one.get("cpu")?.[0]);
  const mem = one.get("mem");
  const total = num(mem?.[1] ?? one.get("memtotal")?.[0]);
  const used = mem ? num(mem[0]) : parseVmStat(many.vm!.join("\n"));
  const disks = many.disk!.flatMap((l) => {
    const [size, free, name] = l.split("\t");
    const s = num(size);
    const f = num(free);
    return s && f !== undefined ? [{ name: name || "/", free: f * 1024, total: s * 1024 }] : [];
  });
  const gpus = [...parseNvidia(many.gpu!), ...parseIoreg(many.ioreg!.join("\n"))];
  return {
    os: sys,
    version: one.get("version")?.[0] || undefined,
    cpu: percent === undefined ? undefined : { percent: Math.round(percent), cores: num(one.get("cores")?.[0]), name: cpuName(one.get("cpuname")?.[0]) },
    memory: used !== undefined && total ? { used, total } : undefined,
    disks: disks.length ? disks : undefined,
    gpus: gpus.length ? gpus : undefined,
  };
}

/** "Intel(R) Core(TM) i9-9900K CPU @ 3.60GHz" as people say it. */
function cpuName(s?: string): string | undefined {
  return s?.replace(/\((R|TM)\)/gi, "").replace(/\s+(CPU\s*)?@.*$/, "").replace(/\s+\d+-Core Processor$/, "").replace(/\s+/g, " ").trim() || undefined;
}

/** Which system answers at the end of an SSH host. */
export async function detectOs(host: string): Promise<Os> {
  const r = await ssh(host, "uname -s", { ms: PROBE_MS });
  if (r.code === 0 && /Darwin/.test(r.out)) return "macos";
  if (r.code === 0 && /Linux|BSD/.test(r.out)) return "linux";
  // 255 is ssh itself: no such host, refused, no key
  if (r.code === 255 || r.code === null) throw new Error(lastLine(r));
  const w = await ssh(host, encoded("$PSVersionTable.PSVersion.Major"), { ms: PROBE_MS });
  if (w.code === 0 && /^\d+/.test(w.out.trim())) return "windows";
  throw new Error("neither sh nor PowerShell answered there");
}

export async function probeOver(host: string, system: Os): Promise<Gauges> {
  const r = system === "windows" ? await ssh(host, encoded(PS_PROBE), { ms: PROBE_MS }) : await ssh(host, "sh -s", { ms: PROBE_MS, input: SH_PROBE });
  if (r.code !== 0) throw new Error(lastLine(r));
  return parseProbe(r.out);
}

// ---------------------------------------------------------------- this machine

const output = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(file, args, { encoding: "utf8", timeout: 8000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (_e, out) => resolve(String(out ?? ""))));

let before: { busy: number; all: number } | undefined;
function ticks(): { busy: number; all: number } {
  let busy = 0;
  let all = 0;
  for (const c of os.cpus()) {
    const { idle, ...rest } = c.times;
    const b = Object.values(rest).reduce((n, x) => n + x, 0);
    busy += b;
    all += b + idle;
  }
  return { busy, all };
}

/** Busy since the last reading; the first one waits half a second to have something to compare. */
async function cpuPercent(): Promise<number> {
  const from = before ?? ticks();
  if (!before) await new Promise((r) => setTimeout(r, 500));
  before = ticks();
  return before.all > from.all ? Math.round((100 * (before.busy - from.busy)) / (before.all - from.all)) : 0;
}

let windowsDrives: { at: number; names: string[] } | undefined;
/** Windows drives that are disks of this computer, asked once an hour. A cloud drive poses as one, formatted FAT32. */
async function drives(): Promise<string[]> {
  if (process.platform === "darwin") return ["/"];
  if (process.platform === "win32") {
    if (!windowsDrives || Date.now() - windowsDrives.at > 3_600_000) {
      const out = await output("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ? FileSystem -ne 'FAT32' | % DeviceID"]);
      windowsDrives = { at: Date.now(), names: out.split(/\s+/).filter((x) => /^[A-Z]:$/.test(x)) };
    }
    return windowsDrives.names;
  }
  try {
    const seen = new Set<string>();
    return fs
      .readFileSync("/proc/mounts", "utf8")
      .split("\n")
      .map((l) => l.split(" "))
      .filter(([dev, at]) => dev?.startsWith("/") && !dev.includes("loop") && !/^\/(boot|snap)/.test(at ?? "") && !seen.has(dev) && seen.add(dev))
      .map(([, at]) => at!);
  } catch {
    return ["/"];
  }
}

export async function probeHere(): Promise<Gauges> {
  const mac = process.platform === "darwin";
  const [percent, names, nvidia, vm, ioreg] = await Promise.all([
    cpuPercent(),
    drives(),
    mac ? "" : output("nvidia-smi", ["--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"]),
    mac ? output("/usr/bin/vm_stat", []) : "",
    mac ? output("/usr/sbin/ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"]) : "",
  ]);
  const disks = (
    await Promise.all(
      names.map(async (name) => {
        try {
          const s = await fs.promises.statfs(name.endsWith(":") ? `${name}\\` : name);
          return { name, free: s.bavail * s.bsize, total: s.blocks * s.bsize };
        } catch {
          return undefined;
        }
      }),
    )
  ).filter((d) => d !== undefined && d.total > 0) as NonNullable<Gauges["disks"]>;
  const gpus = mac ? parseIoreg(ioreg) : parseNvidia(nvidia.split(/\r?\n/));
  const total = os.totalmem();
  return {
    os: mac ? "macos" : process.platform === "win32" ? "windows" : "linux",
    version: systemVersion(),
    cpu: { percent, cores: os.cpus().length, name: cpuName(os.cpus()[0]?.model) },
    memory: { used: (mac ? parseVmStat(vm) : undefined) ?? total - os.freemem(), total },
    disks: disks.length ? disks : undefined,
    gpus: gpus.length ? gpus : undefined,
  };
}

let version: string | undefined;
function systemVersion(): string {
  if (version) return version;
  if (process.platform === "darwin") {
    try {
      const plist = fs.readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8");
      const v = /<key>ProductVersion<\/key>\s*<string>([^<]+)</.exec(plist)?.[1];
      if (v) return (version = `macOS ${v}`);
    } catch {
      // named by its kernel then
    }
  }
  if (process.platform === "linux") {
    try {
      const v = /^PRETTY_NAME="?([^"\n]+)/m.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1];
      if (v) return (version = v);
    } catch {
      // named by its kernel then
    }
  }
  return (version = process.platform === "win32" ? os.version() : `${os.type()} ${os.release()}`);
}
