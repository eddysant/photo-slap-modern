# Temporary. argv: old | new
import sys
def sub(p,a,b):
    s=open(p,newline='').read(); assert a in s,(p,a); open(p,'w',newline='').write(s.replace(a,b))
W='src/workers/upscaleWorker.ts'; H='src/hooks/useUpscaled.ts'; T='scripts/smoke-packaged.mjs'
sub(W,"if (!model) post({ type: 'no-gpu' });","if (!model) post({ type: 'no-gpu', why: 'null adapter @' + Math.round(performance.now()) } as any);")
sub(W,"{ type: 'lost' } :","{ type: 'lost', why: String(err).slice(0, 300) } as any :")
sub(H,"            const message = e.data;\n","            const message = e.data;\n            if ((message as any).why) (window as any).__why = ((window as any).__why ?? '') + Math.round(performance.now()) + ' ' + message.type + ': ' + (message as any).why + ' | ';\n")
if sys.argv[1]=='new':
    sub(H,"if (message.type === 'no-gpu') return unavailable();\n            if (message.type === 'lost') {","if (message.type === 'no-gpu' || message.type === 'lost') {")
    sub(H,"else setLife(n => n + 1);","else setTimeout(() => setLife(n => n + 1), 2000);")
sub(T,"        check('four times its size'","        console.log('WHY', await cdp.evaluate('(window.__why ?? \"-\")'), '| SAID', await cdp.evaluate('window.__said'), appLog.split('\\n').filter(l => /gpu|dawn|vulkan|swift/i.test(l)).slice(-4).join(' ; ').slice(0, 900));\n        check('four times its size'")
sub(T,"90_000","40_000")
