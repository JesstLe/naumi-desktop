import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export const NATIVE_COMMAND_SHA='609b10dcba6fa782d5d1f9819c1afb11bfcb6ae6b23bdc28be4f87699503aba6';
export const OPEN_IN_APP_CLIENT_SHA='461eefbd89bf448abce7215a2ec60355ed6cb06533833292fece150a8bde90f8';
export const SESSION_CONTROLLER_SHA='4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd';
export const DELIVERABLES_HOST_SHA='0ad0b4f4e1cf715c28aeb513a41bc08b09c3c84c36b7f81a60a41ddec7ade3a1';

const sha=s=>createHash('sha256').update(s).digest('hex');

const NATIVE_COMMAND_MARK='Naumi Windows file open resilience v1';
const OPEN_IN_APP_MARK='Naumi file context menu resilience v1';
const SESSION_CONTROLLER_MARK='Naumi Windows canonical path verify v1';
const DELIVERABLES_HOST_MARK='Naumi Windows deliverables path verify v1';

function transform(original,expected,mark,edit){
 if(original.includes(mark))throw Error('NATIVE_FILE_OPEN_USE_ORIGINAL_FOR_TRANSFORM');
 if(sha(original)!==expected)throw Error('NATIVE_FILE_OPEN_UPSTREAM_CHANGED');
 let code=original;
 const replace=(a,b)=>{
  if(code.split(a).length!==2)throw Error('NATIVE_FILE_OPEN_ANCHOR_CHANGED '+a.slice(0,70));
  code=code.replace(a,b);
 };
 edit(replace);
 return code;
}

/**
 * Windows native file association and open/reveal resilience:
 * - Isolate inbox PSModulePath when spawning Windows PowerShell 5.1.
 * - Guard per-handler COM GetName/GetUIName calls so one broken handler (e.g. .html E_FAIL)
 *   does not abort List() or OpenRegistered().
 * - Match UWP/packaged default apps via ASSOCSTR_FRIENDLYAPPNAME fallback when executable/appId
 *   do not match (ignoring OpenWith.exe).
 * - Bound WithShellLifetime COM refcount drain so packaged apps (Paint/Photos) do not deadlock.
 * - Coalesce and briefly cache Windows extension association lists (60s TTL) for real OS queries.
 */
export function extendNativeCommand(original){
 return transform(original,NATIVE_COMMAND_SHA,NATIVE_COMMAND_MARK,replace=>{
  replace(
`const runNativeCommand = (command, args, signal, window) => new Promise((resolve, reject) => {
\texecFile(command, [...args], {
\t\tencoding: "utf8",
\t\tsignal,
\t\twindowsHide: window === "hidden"
\t}, (error, stdout, stderr) => {`,
`// ${NATIVE_COMMAND_MARK}
const runNativeCommand = (command, args, signal, window) => new Promise((resolve, reject) => {
\tconst options = {
\t\tencoding: "utf8",
\t\tsignal,
\t\twindowsHide: window === "hidden"
\t};
\tif (process.platform === "win32" && command === "powershell.exe") {
\t\toptions.env = {
\t\t\t...process.env,
\t\t\tPSModulePath: join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\\\Windows", "System32", "WindowsPowerShell", "v1.0", "Modules")
\t\t};
\t}
\texecFile(command, [...args], options, (error, stdout, stderr) => {`
  );

  replace(
`using System;
using System.Collections.Generic;
using System.Drawing;`,
`using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;`
  );

  replace(
`          try {
            while (Marshal.ReadInt32(count) > owned) {
              Message message;
              if (GetMessage(out message, IntPtr.Zero, 0, 0) <= 0) throw new InvalidOperationException("Shell handoff message loop ended");
              TranslateMessage(ref message);
              DispatchMessage(ref message);
            }
          } finally { KillTimer(IntPtr.Zero, timer); }`,
`          try {
            var deadline = Stopwatch.StartNew();
            while (Marshal.ReadInt32(count) > owned && deadline.ElapsedMilliseconds < 2500) {
              Message message;
              if (GetMessage(out message, IntPtr.Zero, 0, 0) <= 0) throw new InvalidOperationException("Shell handoff message loop ended");
              TranslateMessage(ref message);
              DispatchMessage(ref message);
            }
          } finally { KillTimer(IntPtr.Zero, timer); }`
  );

  replace(
`  static void Visit(string path, Action<IHandler> visit) {
    var extension = Path.GetExtension(path);
    if (extension.Length == 0) return;
    IEnumHandlers handlers;
    SHAssocEnumHandlers(extension, 0, out handlers);
    try {
      while (true) {
        IHandler handler; uint fetched;
        int result = handlers.Next(1, out handler, out fetched);
        Marshal.ThrowExceptionForHR(result);
        if (result != 0 || fetched == 0) break;
        try { visit(handler); } finally { Marshal.FinalReleaseComObject(handler); }
      }
    } finally { Marshal.FinalReleaseComObject(handlers); }
  }
  public static Application[] List(string path) {
    var extension = Path.GetExtension(path);
    var executable = extension.Length == 0 ? null : Associated(extension, 2);
    var appId = extension.Length == 0 ? null : Associated(extension, 21);
    var apps = new List<Application>();
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    Visit(path, delegate(IHandler handler) {
      string id, name;
      handler.GetName(out id); handler.GetUIName(out name);
      if (!seen.Add(id)) return;
      apps.Add(new Application { id = id, name = name, icon = IconData(handler, id),
        @default = String.Equals(id, executable, StringComparison.OrdinalIgnoreCase) || String.Equals(id, appId, StringComparison.OrdinalIgnoreCase) });
    });
    return apps.ToArray();
  }
  public static void Open(string path, string application) {
    WithShellLifetime(delegate { OpenRegistered(path, application); });
  }
  static void OpenRegistered(string path, string application) {
    bool opened = false;
    Visit(path, delegate(IHandler handler) {
      string id; handler.GetName(out id);
      if (opened || !String.Equals(id, application, StringComparison.OrdinalIgnoreCase)) return;
      var iid = typeof(IShellItem).GUID;
      IShellItem item;
      SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
      IDataObject data = null;
      try {
        var bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
        var dataIid = typeof(IDataObject).GUID;
        item.BindToHandler(IntPtr.Zero, ref bhid, ref dataIid, out data);
        handler.Invoke(data);
        opened = true;
      } finally {
        if (data != null) Marshal.FinalReleaseComObject(data);
        Marshal.FinalReleaseComObject(item);
      }
    });
    if (!opened) throw new InvalidOperationException("Application is not registered for this file");
  }`,
`  static void Visit(string path, Func<IHandler, bool> visit) {
    var extension = Path.GetExtension(path);
    if (extension.Length == 0) return;
    IEnumHandlers handlers;
    SHAssocEnumHandlers(extension, 0, out handlers);
    try {
      while (true) {
        IHandler handler; uint fetched;
        int result = handlers.Next(1, out handler, out fetched);
        Marshal.ThrowExceptionForHR(result);
        if (result != 0 || fetched == 0) break;
        bool cont = true;
        try { cont = visit(handler); } finally { Marshal.FinalReleaseComObject(handler); }
        if (!cont) break;
      }
    } finally { Marshal.FinalReleaseComObject(handlers); }
  }
  public static Application[] List(string path) {
    var extension = Path.GetExtension(path);
    var executable = extension.Length == 0 ? null : Associated(extension, 2);
    var friendly = extension.Length == 0 ? null : Associated(extension, 4);
    var appId = extension.Length == 0 ? null : Associated(extension, 21);
    var apps = new List<Application>();
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    Visit(path, delegate(IHandler handler) {
      string id, name;
      try { handler.GetName(out id); handler.GetUIName(out name); } catch (Exception) { return true; }
      if (String.IsNullOrEmpty(id) || !seen.Add(id)) return true;
      apps.Add(new Application { id = id, name = name ?? id, icon = IconData(handler, id),
        @default = String.Equals(id, executable, StringComparison.OrdinalIgnoreCase) || String.Equals(id, appId, StringComparison.OrdinalIgnoreCase) });
      return true;
    });
    if (!apps.Exists(delegate(Application app) { return app.@default; }) &&
        !String.IsNullOrEmpty(friendly) &&
        (String.IsNullOrEmpty(executable) || !executable.EndsWith("\\\\OpenWith.exe", StringComparison.OrdinalIgnoreCase))) {
      var matched = apps.Find(delegate(Application app) {
        return String.Equals(app.name, friendly, StringComparison.OrdinalIgnoreCase) || String.Equals(app.id, friendly, StringComparison.OrdinalIgnoreCase);
      });
      if (matched != null) matched.@default = true;
    }
    return apps.ToArray();
  }
  public static void Open(string path, string application) {
    WithShellLifetime(delegate { OpenRegistered(path, application); });
  }
  static void OpenRegistered(string path, string application) {
    bool opened = false;
    Visit(path, delegate(IHandler handler) {
      if (opened) return false;
      string id;
      try { handler.GetName(out id); } catch (Exception) { return true; }
      if (String.IsNullOrEmpty(id) || !String.Equals(id, application, StringComparison.OrdinalIgnoreCase)) return true;
      var iid = typeof(IShellItem).GUID;
      IShellItem item;
      SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
      IDataObject data = null;
      try {
        var bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
        var dataIid = typeof(IDataObject).GUID;
        item.BindToHandler(IntPtr.Zero, ref bhid, ref dataIid, out data);
        handler.Invoke(data);
        opened = true;
      } finally {
        if (data != null) Marshal.FinalReleaseComObject(data);
        Marshal.FinalReleaseComObject(item);
      }
      return false;
    });
    if (!opened) throw new InvalidOperationException("Application is not registered for this file");
  }`
  );

  replace(
`\tif (target.platform !== "win32") return [];
\tconst stdout = await windowsFileApplications(target.path, null, signal, run);
\treturn parseNativeFileApplications(JSON.parse(stdout));
}`,
`\tif (target.platform !== "win32") return [];
\tif (internals.run === void 0) {
\t\tconst extension = extname(target.path).toLowerCase();
\t\tif (extension === "") return [];
\t\tconst now = Date.now();
\t\tconst cached = windowsAppsCache.get(extension);
\t\tif (cached !== void 0 && cached.expiresAt > now) return cached.apps.map((app) => ({ ...app }));
\t\tlet flight = windowsAppsInFlight.get(extension);
\t\tif (flight === void 0) {
\t\t\tflight = windowsFileApplications(target.path, null, AbortSignal.timeout(15e3), run).then((stdout) => {
\t\t\t\tconst parsed = parseNativeFileApplications(JSON.parse(stdout));
\t\t\t\twindowsAppsCache.set(extension, {
\t\t\t\t\tapps: parsed,
\t\t\t\t\texpiresAt: Date.now() + WINDOWS_APPS_CACHE_TTL_MS
\t\t\t\t});
\t\t\t\treturn parsed;
\t\t\t}).finally(() => {
\t\t\t\twindowsAppsInFlight.delete(extension);
\t\t\t});
\t\t\tflight.catch(() => {});
\t\t\twindowsAppsInFlight.set(extension, flight);
\t\t}
\t\treturn (await raceAbort(flight, signal)).map((app) => ({ ...app }));
\t}
\tconst stdout = await windowsFileApplications(target.path, null, signal, run);
\treturn parseNativeFileApplications(JSON.parse(stdout));
}
const WINDOWS_APPS_CACHE_TTL_MS = 60e3;
const windowsAppsCache = /* @__PURE__ */ new Map();
const windowsAppsInFlight = /* @__PURE__ */ new Map();
function raceAbort(promise, signal) {
\tsignal.throwIfAborted();
\treturn new Promise((resolve, reject) => {
\t\tconst onAbort = () => {
\t\t\treject(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
\t\t};
\t\tsignal.addEventListener("abort", onAbort, { once: true });
\t\tpromise.then((value) => {
\t\t\tsignal.removeEventListener("abort", onAbort);
\t\t\tresolve(value);
\t\t}, (error) => {
\t\t\tsignal.removeEventListener("abort", onAbort);
\t\t\treject(error);
\t\t});
\t});
}`
  );
 });
}

/**
 * Client open-in-app file context menu & desktop availability resilience:
 * - Soft-bound paths.applications() inside open-in-app.file (550ms) so cold Windows PowerShell
 *   queries never hit context-menu's 1000ms abort timeout and drop reveal/open items.
 * - Keep "Open in default application" enabled whenever desktop is available, invoking the OS
 *   default association directly (consistent with OpenTargetButton's default action).
 * - Retry failed canOpenWorkspacePath() reads and reset on connection/reset.
 */
export function extendOpenInAppClient(original){
 return transform(original,OPEN_IN_APP_CLIENT_SHA,OPEN_IN_APP_MARK,replace=>{
  replace(
`\t\t\t\t\tconst apps = desktop ? await paths.applications(absolutePath, signal) : [];
\t\t\t\t\tsignal.throwIfAborted();`,
`\t\t\t\t\t// ${OPEN_IN_APP_MARK}
\t\t\t\t\tconst apps = desktop ? await (async () => {
\t\t\t\t\t\tconst budget = new AbortController();
\t\t\t\t\t\tconst timer = setTimeout(() => budget.abort(), 550);
\t\t\t\t\t\ttry {
\t\t\t\t\t\t\treturn await paths.applications(absolutePath, AbortSignal.any([signal, budget.signal]));
\t\t\t\t\t\t} catch (_error) {
\t\t\t\t\t\t\treturn null;
\t\t\t\t\t\t} finally {
\t\t\t\t\t\t\tclearTimeout(timer);
\t\t\t\t\t\t}
\t\t\t\t\t})() : [];
\t\t\t\t\tsignal.throwIfAborted();`
  );

  replace(
`\t\t\t\t\t\t\tdisabled: application === void 0,
\t\t\t\t\t\t\t...absolutePath === void 0 || application === void 0 ? {} : { run: () => open(absolutePath, "open", application.id) }`,
`\t\t\t\t\t\t\tdisabled: !desktop,
\t\t\t\t\t\t\t...absolutePath === void 0 || !desktop ? {} : { run: () => open(absolutePath, "open") }`
  );

  replace(
`\t\t\tasync run() {
\t\t\t\tlet available = false;
\t\t\t\ttry {
\t\t\t\t\tconst result = await this.remote.session.canOpenWorkspacePath();
\t\t\t\t\tavailable = result.ok && result.value;
\t\t\t\t} catch {}
\t\t\t\tthis.desktop.set(available);
\t\t\t}`,
`\t\t\treset() {
\t\t\t\tthis.loading = void 0;
\t\t\t\tthis.desktop.set(null);
\t\t\t}
\t\t\tasync run() {
\t\t\t\tlet available = false;
\t\t\t\tlet settled = false;
\t\t\t\ttry {
\t\t\t\t\tconst result = await this.remote.session.canOpenWorkspacePath();
\t\t\t\t\tif (result.ok) {
\t\t\t\t\t\tsettled = true;
\t\t\t\t\t\tavailable = result.value;
\t\t\t\t\t}
\t\t\t\t} catch {}
\t\t\t\tif (!settled) this.loading = void 0;
\t\t\t\tthis.desktop.set(available);
\t\t\t}`
  );

  replace(
`\t\t\tconst paths = new OpenInAppPathController(ctx.remote);`,
`\t\t\tconst paths = new OpenInAppPathController(ctx.remote);
\t\t\tctx.on("connection/reset", () => {
\t\t\t\tpaths.reset();
\t\t\t});`
  );
 });
}

/**
 * Accept canonical Windows drive/directory casing differences in verifyDesktopPath
 * while keeping symlink/containment rejection intact and returning canonical realpath.
 */
export function extendSessionController(original){
 return transform(original,SESSION_CONTROLLER_SHA,SESSION_CONTROLLER_MARK,replace=>{
  replace(
`\t\tasync verifyDesktopPath(path, signal) {
\t\t\tif (path.length === 0) throw new RemoteError("gateway/bad-request", "A non-empty file path is required", {});
\t\t\tsignal.throwIfAborted();
\t\t\tconst hostPath = resolve(path);
\t\t\tconst { fs } = this.ctx;
\t\t\tconst mapped = fs.processPathFromHostPath(hostPath);
\t\t\tif (mapped === void 0 || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) throw new RemoteError("gateway/bad-request", "Path has no verified Host path", {});
\t\t\tsignal.throwIfAborted();
\t\t\treturn hostPath;
\t\t}`,
`\t\tasync verifyDesktopPath(path, signal) {
\t\t\t// ${SESSION_CONTROLLER_MARK}
\t\t\tif (path.length === 0) throw new RemoteError("gateway/bad-request", "A non-empty file path is required", {});
\t\t\tsignal.throwIfAborted();
\t\t\tconst hostPath = resolve(path);
\t\t\tconst { fs } = this.ctx;
\t\t\tconst mapped = fs.processPathFromHostPath(hostPath);
\t\t\tconst resolved = mapped === void 0 ? void 0 : fs.processPath(await fs.resolve(mapped, { signal }));
\t\t\tif (resolved === void 0 || resolved !== hostPath && (process.platform !== "win32" || resolved.toLowerCase() !== hostPath.toLowerCase())) throw new RemoteError("gateway/bad-request", "Path has no verified Host path", {});
\t\t\tsignal.throwIfAborted();
\t\t\treturn resolved;
\t\t}`
  );
 });
}

/**
 * Match verifyDesktopPath's Windows canonical casing verification in deliverables HTTP routes.
 */
export function extendDeliverablesHost(original){
 return transform(original,DELIVERABLES_HOST_SHA,DELIVERABLES_HOST_MARK,replace=>{
  replace(
`async function openVerified(ctx, request, path, action) {
\tconst { fs } = ctx;
\tconst mapped = fs.processPathFromHostPath(path);
\tif (mapped === void 0 || fs.processPath(await fs.resolve(mapped, { signal: request.signal })) !== path) return new Response("Path has no verified Host path.", { status: 422 });
\trequest.signal.throwIfAborted();
\tif (request.method === "GET") return Response.json(await ctx.sessionController.workspacePathApplications({ path }, request.signal), { headers: { "cache-control": "no-store" } });
\tconst application = new URL(request.url).searchParams.get("application");
\tawait ctx.sessionController.openWorkspacePath({
\t\tpath,
\t\t...action === "reveal" ? { action } : application === null ? {} : { application }
\t}, request.signal);`,
`async function openVerified(ctx, request, path, action) {
\t// ${DELIVERABLES_HOST_MARK}
\tconst { fs } = ctx;
\tconst mapped = fs.processPathFromHostPath(path);
\tconst resolved = mapped === void 0 ? void 0 : fs.processPath(await fs.resolve(mapped, { signal: request.signal }));
\tif (resolved === void 0 || resolved !== path && (process.platform !== "win32" || resolved.toLowerCase() !== path.toLowerCase())) return new Response("Path has no verified Host path.", { status: 422 });
\trequest.signal.throwIfAborted();
\tif (request.method === "GET") return Response.json(await ctx.sessionController.workspacePathApplications({ path: resolved }, request.signal), { headers: { "cache-control": "no-store" } });
\tconst application = new URL(request.url).searchParams.get("application");
\tawait ctx.sessionController.openWorkspacePath({
\t\tpath: resolved,
\t\t...action === "reveal" ? { action } : application === null ? {} : { application }
\t}, request.signal);`
  );
 });
}

const TARGETS={
 nativeCommand:['@deepseek-ai/dsh-native-command/lib/index.js',extendNativeCommand,NATIVE_COMMAND_SHA],
 openInApp:['@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js',extendOpenInAppClient,OPEN_IN_APP_CLIENT_SHA],
 sessionController:['@deepseek-ai/dsh-api-session-controller/lib/index.js',extendSessionController,SESSION_CONTROLLER_SHA],
 deliverablesHost:['@deepseek-ai/dsh-client-ui-deliverables/lib/index.js',extendDeliverablesHost,DELIVERABLES_HOST_SHA],
};

export function installNativeFileOpen(file,kind){
 const spec=TARGETS[kind];
 if(!spec)throw Error('NATIVE_FILE_OPEN_UNKNOWN_KIND '+kind);
 const [,extend,expected]=spec;
 const before=fs.readFileSync(file,'utf8'),backup=file+'.naumi-original';
 const original=sha(before)===expected?before:fs.existsSync(backup)?fs.readFileSync(backup,'utf8'):null;
 if(original===null||sha(original)!==expected)throw Error('NATIVE_FILE_OPEN_ORIGINAL_CHANGED');
 const after=extend(original);
 if(before===after)return {changed:false,sha256:sha(after)};
 if(sha(before)!==expected)throw Error('NATIVE_FILE_OPEN_EXTENSION_CHANGED');
 if(fs.existsSync(backup)&&sha(fs.readFileSync(backup))!==expected)throw Error('NATIVE_FILE_OPEN_BACKUP_CHANGED');
 if(!fs.existsSync(backup))fs.writeFileSync(backup,before);
 const temp=file+'.'+randomUUID()+'.tmp';
 try{fs.writeFileSync(temp,after);fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
 return {changed:true,originalSHA256:expected,sha256:sha(after)};
}

export function installNativeFileOpenExtensions(root){
 const out={};
 for(const [kind,[rel]]of Object.entries(TARGETS))out[kind]=installNativeFileOpen(path.join(root,rel),kind);
 return out;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 console.log('NATIVE_FILE_OPEN '+JSON.stringify(installNativeFileOpenExtensions(path.resolve(process.argv[2]??'node_modules'))));
}
