import esbuild from "esbuild";
import process from "process";
import { builtinModules as builtins } from "node:module";

const prod = process.argv[2] === "production";

function buildTime() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", ...builtins],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  // Nur im Release minifizieren – im Dev-Build bleibt der Code lesbar (mit Inline-Sourcemap).
  // Zahlt die chrono-Sprachpakete mehr als aus: 971K -> 629K, also kleiner als die 686K, die
  // vorher OHNE chrono ausgeliefert wurden.
  minify: prod,
  treeShaking: true,
  outfile: "main.js",
  // Build-Zeitpunkt (lokal, YYYY-MM-DD HH:mm) – im Einstellungs-Banner sichtbar.
  define: { __BUILD_TIME__: JSON.stringify(buildTime()) },
});

if (prod) {
  await ctx.rebuild();
  process.exit(0);
} else {
  await ctx.watch();
}
