// Loads a mod's pure module (or a slice of one) without Herdr: import lines and `export` keywords are
// dropped and the named functions returned. Mods import "herdr"/"gpui-kit", which Node can't resolve.
import fs from "fs";

export function load(path, names, { from, to } = {}) {
  let src = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  if (from) src = src.slice(src.indexOf(from), to ? src.indexOf(to) : undefined);
  src = src.replace(/^import .*$/gm, "").replace(/^export (default )?/gm, "");
  return new Function(`${src}\nreturn { ${names.join(", ")} };`)();
}
