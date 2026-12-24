// Temporary: only the mediate launch of e2e.mjs. To be removed.
import fs from 'node:fs';
let s = fs.readFileSync('scripts/e2e.mjs', 'utf8');
const i = s.indexOf("console.log('Launching app against', fixture);");
const t = s.indexOf('try {\n    const page = await waitForPage();');
const k = s.indexOf("    if (process.platform === 'darwin') {\n        console.log('clean up with mediate');");
if (i < 0 || t < 0 || k < 0) throw new Error('e2e.mjs moved');
s = s.slice(0, i) + s.slice(i, t).replace('child = launchApp(fixture);', '') + 'try {\n'
    + s.slice(k).replace('cdp.close();\n        await shutdownApp(child);', '');
const wait = "            for (let i = 0; i < 600 && !seen; i++) {\n";
if (!s.includes(wait)) throw new Error('no wait');
s = s.replace(wait, `            const look = when => { console.log('--', when); const r = spawnSync('bash', ['scripts/probe-look.sh', userData.dir, mediateFixture], { encoding: 'utf8' }); console.log(r.stdout, r.stderr); };
` + wait + "                if (i === 10 || i === 160 || i === 400) look(i / 2 + 's');\n");
s = s.replace("            check('Terminal starts mediate on it", "            look('end'); console.log(appLog.slice(-1500));\n            check('Terminal starts mediate on it");
fs.writeFileSync('scripts/probe-run.mjs', s);
