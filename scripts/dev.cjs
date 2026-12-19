// Local source development only; this entry is outside the npm files allowlist.
// Launch through the fixed tsx CLI so CJS require can resolve source .js imports to .ts.
const { readdirSync, readFileSync } = require('node:fs');
const { resolve, relative, sep, isAbsolute } = require('node:path');
const { createHash } = require('node:crypto');

const sourceRoot = resolve(__dirname, '../src');
const serverPath = resolve(sourceRoot, 'server.ts');

function sourceVersion() {
  const hash = createHash('sha256');
  function visit(directory) {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const filename = resolve(directory, entry.name);
      if (entry.isDirectory()) visit(filename);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|json)$/.test(entry.name)) {
        hash.update(relative(sourceRoot, filename)).update('\0').update(readFileSync(filename)).update('\0');
      }
    }
  }
  visit(sourceRoot);
  return hash.digest('hex');
}

function isSource(filename) {
  const local = relative(sourceRoot, filename);
  return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

function collect(implementation, target, config, options) {
  const callbacks = new Map();
  implementation.registerTools({
    server: target.server,
    registerTool(name, definition, callback) {
      if (callbacks.has(name)) throw new Error('Duplicate tool registration');
      callbacks.set(name, { definition, callback });
    },
  }, config, options);
  return callbacks;
}

void (async () => {
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let version = sourceVersion();
  const initial = require(serverPath);
  const config = require(resolve(sourceRoot, 'config.ts')).loadConfig();
  let callbacks;

  function currentCallback(name) {
    const nextVersion = sourceVersion();
    if (nextVersion !== version) {
      // Keep SDK modules and the connected transport intact. Calls already in
      // progress retain their old closures and are never restarted or replayed.
      for (const filename of Object.keys(require.cache)) if (isSource(filename)) delete require.cache[filename];
      module.children = module.children.filter(child => !isSource(child.filename));
      const implementation = require(serverPath);
      const next = collect(implementation, server, config, options);
      if (next.size !== callbacks.size || [...callbacks.keys()].some(key => !next.has(key)) || sourceVersion() !== nextVersion) {
        throw new Error('Restart required or source changed during reload');
      }
      // Publish a complete generation only after loading succeeds. A failed
      // load blocks this call; a later intended call can load corrected source.
      callbacks = next;
      version = nextVersion;
    }
    const entry = callbacks.get(name);
    if (!entry) throw new Error('Tool unavailable');
    return entry.callback;
  }

  const server = initial.createServer(config, options, (target, startupConfig, startupOptions) => {
    callbacks = collect(initial, target, startupConfig, startupOptions);
    for (const [name, entry] of callbacks) {
      // The real SDK owns registration, validation, initialization and forms.
      target.registerTool(name, entry.definition, async (...args) => {
        try {
          const callback = currentCallback(name);
          return await callback(...args);
        } catch {
          return { isError: true, content: [{ type: 'text', text: 'Local source reload or call failed safely. Fix the source or restart the client; do not automatically retry uploads.' }] };
        }
      });
    }
  });
  if (sourceVersion() !== version) throw new Error('Source changed during startup');
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    controller.abort();
    void server.close().catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.stdin.once('end', close);
  server.server.onclose = () => controller.abort();
  await server.connect(new StdioServerTransport());
})().catch(() => {
  // stdout is reserved for JSON-RPC; source paths and exception details stay private.
  process.stderr.write('MuxSense development server could not start. Check local source and explicit environment configuration.\n');
  process.exitCode = 1;
});
