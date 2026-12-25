/**
 * Draws a video's frames enlarged and sharpened, on the GPU.
 *
 * This is AMD's FidelityFX Super Resolution 1 (MIT, see public/licenses),
 * its two passes written for WebGL: EASU enlarges along the edges it finds
 * rather than across them, and RCAS sharpens the result, by as much as it can
 * without halos and by less where there is only grain. It adds no detail, and
 * so none that changes from frame to frame.
 */

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;

/** Edge Adaptive Spatial Upsampling: FsrEasuF, reading the twelve pixels one by one (WebGL has no gather). */
const EASU = `#version 300 es
precision highp float;
uniform highp sampler2D frame;
uniform vec2 drawn; // the size being drawn at
out vec4 color;

vec3 at(ivec2 p) { return texelFetch(frame, clamp(p, ivec2(0), textureSize(frame, 0) - 1), 0).rgb; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void tap(inout vec3 sum, inout float weight, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c) {
    vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * len;
    float d2 = min(dot(v, v), clp);
    float wB = 2.0 / 5.0 * d2 - 1.0;
    float wA = lob * d2 - 1.0;
    wB = 25.0 / 16.0 * wB * wB - (25.0 / 16.0 - 1.0);
    float w = wB * wA * wA;
    sum += c * w;
    weight += w;
}

// Which way the edge runs at one of the four nearest pixels, and how much of one it is.
void edge(inout vec2 dir, inout float len, float w, float a, float b, float c, float d, float e) {
    vec2 across = vec2(d - b, e - a);
    vec2 steepest = max(max(abs(vec2(d, e) - c), abs(c - vec2(b, a))), 1.0 / 32768.0);
    vec2 one = clamp(abs(across) / steepest, 0.0, 1.0);
    dir += across * w;
    len += dot(one * one, vec2(w));
}

void main() {
    // The texture's own size: a clip whose pixels are not square is stored at
    // one shape and shown at another.
    vec2 pp = gl_FragCoord.xy * vec2(textureSize(frame, 0)) / drawn - 0.5;
    ivec2 p = ivec2(floor(pp));
    pp = fract(pp);
    //   b c
    // e f g h
    // i j k l
    //   n o
    vec3 b = at(p + ivec2(0, -1)), c = at(p + ivec2(1, -1));
    vec3 e = at(p + ivec2(-1, 0)), f = at(p), g = at(p + ivec2(1, 0)), h = at(p + ivec2(2, 0));
    vec3 i = at(p + ivec2(-1, 1)), j = at(p + ivec2(0, 1)), k = at(p + ivec2(1, 1)), l = at(p + ivec2(2, 1));
    vec3 n = at(p + ivec2(0, 2)), o = at(p + ivec2(1, 2));
    float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(f), gL = luma(g), hL = luma(h);
    float iL = luma(i), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(o);

    vec2 dir = vec2(0.0);
    float len = 0.0;
    edge(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
    edge(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
    edge(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
    edge(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);

    float size = dot(dir, dir);
    dir = size < 1.0 / 32768.0 ? vec2(1.0, 0.0) : dir * inversesqrt(size);
    len = len * 0.5;
    len *= len;
    float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
    vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
    float lob = 0.5 + (1.0 / 4.0 - 0.04 - 0.5) * len;
    float clp = 1.0 / lob;

    vec3 sum = vec3(0.0);
    float weight = 0.0;
    tap(sum, weight, vec2(0, -1) - pp, dir, len2, lob, clp, b);
    tap(sum, weight, vec2(1, -1) - pp, dir, len2, lob, clp, c);
    tap(sum, weight, vec2(-1, 1) - pp, dir, len2, lob, clp, i);
    tap(sum, weight, vec2(0, 1) - pp, dir, len2, lob, clp, j);
    tap(sum, weight, vec2(0, 0) - pp, dir, len2, lob, clp, f);
    tap(sum, weight, vec2(-1, 0) - pp, dir, len2, lob, clp, e);
    tap(sum, weight, vec2(1, 1) - pp, dir, len2, lob, clp, k);
    tap(sum, weight, vec2(2, 1) - pp, dir, len2, lob, clp, l);
    tap(sum, weight, vec2(2, 0) - pp, dir, len2, lob, clp, h);
    tap(sum, weight, vec2(1, 0) - pp, dir, len2, lob, clp, g);
    tap(sum, weight, vec2(1, 2) - pp, dir, len2, lob, clp, o);
    tap(sum, weight, vec2(0, 2) - pp, dir, len2, lob, clp, n);
    // Never outside the four nearest, which is what keeps it from ringing.
    color = vec4(clamp(sum / weight, min(min(f, g), min(j, k)), max(max(f, g), max(j, k))), 1.0);
}`;

/** Robust Contrast Adaptive Sharpening: FsrRcasF, with its noise guard on. */
const RCAS = `#version 300 es
precision highp float;
uniform highp sampler2D frame;
uniform float sharpness;
out vec4 color;

vec3 at(ivec2 p) { return texelFetch(frame, clamp(p, ivec2(0), textureSize(frame, 0) - 1), 0).rgb; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void main() {
    // The frame is stored top row first, and the canvas is drawn bottom row first.
    ivec2 p = ivec2(gl_FragCoord.x, float(textureSize(frame, 0).y) - gl_FragCoord.y);
    vec3 b = at(p + ivec2(0, -1)), d = at(p + ivec2(-1, 0)), e = at(p), f = at(p + ivec2(1, 0)), h = at(p + ivec2(0, 1));
    float bL = luma(b), dL = luma(d), eL = luma(e), fL = luma(f), hL = luma(h);
    float range = max(max(max(bL, dL), max(eL, fL)), hL) - min(min(min(bL, dL), min(eL, fL)), hL);
    float noise = 1.0 - 0.5 * clamp(abs(0.25 * (bL + dL + fL + hL) - eL) / max(range, 1.0 / 32768.0), 0.0, 1.0);
    vec3 low = min(min(b, d), min(f, h)), high = max(max(b, d), max(f, h));
    vec3 hitMin = min(low, e) / max(4.0 * high, 1.0 / 32768.0);
    vec3 hitMax = (1.0 - max(high, e)) / min(4.0 * low - 4.0, -1.0 / 32768.0);
    vec3 lobes = max(-hitMin, hitMax);
    float lobe = max(-(0.25 - 1.0 / 16.0), min(max(lobes.r, max(lobes.g, lobes.b)), 0.0)) * sharpness * noise;
    color = vec4((lobe * (b + d + h + f) + e) / (4.0 * lobe + 1.0), 1.0);
}`;

/** RCAS at its strongest is 1; AMD's own default is 0.2 stops below it. */
const SHARPNESS = 2 ** -0.2;

export interface VideoScaler {
    /** Draw the video's current frame at this size. False while the GPU is still getting ready. */
    draw: (video: HTMLVideoElement, w: number, h: number) => boolean;
    /** Let go of the GPU. The canvas is no more use. */
    dispose: () => void;
}

/** Null when there is no GPU to draw with. */
export function createVideoScaler(canvas: HTMLCanvasElement): VideoScaler | null {
    const gl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power',
    });
    if (!gl) return null;

    // Compiled in the background, and asked about before the first frame: to
    // ask at once is to wait, in the middle of a transition.
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const program = (fragment: string) => {
        const p = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(p, shader);
        }
        gl.linkProgram(p);
        return p;
    };
    const easu = program(EASU);
    const rcas = program(RCAS);
    let isReady = false;
    let drawnAt: WebGLUniformLocation | null = null;
    const prepare = () => {
        if (isReady) return true;
        if (parallel && ![easu, rcas].every(p => gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) return false;
        for (const p of [easu, rcas]) {
            if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
                throw new Error(`The video upscaler did not compile: ${gl.getAttachedShaders(p)?.map(s => gl.getShaderInfoLog(s)).join(' ')}`);
            }
        }
        drawnAt = gl.getUniformLocation(easu, 'drawn');
        gl.useProgram(rcas);
        gl.uniform1f(gl.getUniformLocation(rcas, 'sharpness'), SHARPNESS);
        return isReady = true;
    };

    const texture = () => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        for (const [name, value] of [
            [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        ]) gl.texParameteri(gl.TEXTURE_2D, name, value);
        return t;
    };
    const source = texture();
    const enlarged = texture();
    const target = gl.createFramebuffer();
    gl.bindVertexArray(gl.createVertexArray());
    let size = '';

    return {
        draw(video, w, h) {
            if (!prepare()) return false;
            if (size !== `${w}x${h}`) {
                size = `${w}x${h}`;
                canvas.width = w;
                canvas.height = h;
                gl.viewport(0, 0, w, h);
                gl.bindTexture(gl.TEXTURE_2D, enlarged);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
                gl.bindFramebuffer(gl.FRAMEBUFFER, target);
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, enlarged, 0);
            }
            gl.bindTexture(gl.TEXTURE_2D, source);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target);
            gl.useProgram(easu);
            gl.uniform2f(drawnAt, w, h);
            gl.drawArrays(gl.TRIANGLES, 0, 3);

            gl.bindTexture(gl.TEXTURE_2D, enlarged);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.useProgram(rcas);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            return true;
        },
        dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
    };
}
