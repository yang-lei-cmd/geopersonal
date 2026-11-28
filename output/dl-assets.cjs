const http = require("node:http");
const fs = require("node:fs");
const TOKEN = "Aq3PgmqAByL2fgUzBVwkB958UYv1m4PbZ-PMqurkTt0";
function get(path, cookie) {
  return new Promise((res) => {
    const h = { Accept: "*/*" }; if (cookie) h.Cookie = cookie;
    const r = http.request({ host: "127.0.0.1", port: 3080, path, headers: h }, (x) => {
      const bufs = []; x.on("data", c => bufs.push(c));
      x.on("end", () => res({ s: x.statusCode, b: Buffer.concat(bufs), sc: x.headers["set-cookie"] || [], loc: x.headers.location }));
    });
    r.on("error", e => res({ s: 0, b: Buffer.from("") }));
    r.end();
  });
}
(async () => {
  const a = await get("/?token=" + TOKEN);
  const cookie = a.sc.map(c => c.split(";")[0]).join("; ");
  for (const p of ["/assets/index-Ciz7DZxv.js", "/assets/vendor-BUMdD3V7.js"]) {
    const r = await get(p, cookie);
    const out = "E:/geo/output/web" + p.replace("/assets/", "-");
    fs.writeFileSync(out, r.b);
    console.log(p + " status=" + r.s + " bytes=" + r.b.length + " -> " + out);
  }
})();
