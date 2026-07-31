/**
 * Signed-distance engine (REBUILD.md §4).
 *
 *   1. seed     boundary pixels of the source alpha, refined to sub-pixel
 *   2. jfa      jump flood -> nearest boundary point per pixel
 *   3. resolve  seeds -> a signed distance field
 *   4. draw     influence-modulated band width, then ONE ramp fetch
 *
 * THE LAW (REBUILD.md §3): distort the SHAPE, then build the field, then apply
 * the ramp. Never blur the field or jitter where it is sampled — a blurred
 * distance field is no longer a distance field, band spacing goes uneven and
 * the chroma turns to mush. Shape ops (melt) run on the silhouette alpha
 * BEFORE seeding, and the field is rebuilt from the distorted contour.
 */

const MAX_REGIONS = 6;
/** Kept for source-compatibility with spray/history; unused by the renderer. */
const MESH_N = 4;
/** Mask atlas tile size, one tile per region. */
const MASK_TILE = 384;

export { MAX_REGIONS, MESH_N, MASK_TILE };

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Shape op: blur-then-threshold the silhouette alpha. Counters close, corners
 * round and forms swell — and because this runs before the field is built, the
 * ramp computed afterwards stays crisp on the melted contour.
 */
const MELT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform sampler2D uInfl;   // influence at silhouette resolution
uniform vec2 uRes;
uniform float uMelt;       // max blur radius in px
out vec4 outColor;

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 uv = p / uRes;
  float k = texture(uInfl, uv).r;
  float radius = uMelt * k;

  // Where influence is zero the silhouette must come through untouched.
  if (radius < 0.35) {
    outColor = texture(uSrc, uv);
    return;
  }

  float sum = 0.0;
  float wsum = 0.0;
  float sigma2 = radius * radius * 0.25 + 1e-4;
  float stride = max(radius / 5.0, 1.0);
  for (int j = -5; j <= 5; j++) {
    for (int i = -5; i <= 5; i++) {
      vec2 o = vec2(float(i), float(j)) * stride;
      float w = exp(-0.5 * dot(o, o) / sigma2);
      sum += texture(uSrc, clamp(p + o, vec2(0.5), uRes - 0.5) / uRes).a * w;
      wsum += w;
    }
  }
  float blurred = sum / wsum;

  // Re-threshold around 0.5, keeping a ~1.5px soft edge so the seed pass can
  // still find a sub-pixel boundary.
  float soft = 1.5 / max(radius, 1.0);
  float a = smoothstep(0.5 - soft, 0.5 + soft, blurred);
  outColor = vec4(1.0, 1.0, 1.0, a);
}`;

const SEED_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uRes;
out vec4 outColor;

float alphaAt(vec2 p) { return texture(uSrc, p / uRes).a; }

void main() {
  vec2 p = gl_FragCoord.xy;
  float a = alphaAt(p);
  float l = alphaAt(p + vec2(-1.0, 0.0));
  float r = alphaAt(p + vec2( 1.0, 0.0));
  float d = alphaAt(p + vec2( 0.0,-1.0));
  float u = alphaAt(p + vec2( 0.0, 1.0));

  bool inside = a >= 0.5;
  bool boundary = ((l >= 0.5) != inside) || ((r >= 0.5) != inside)
               || ((d >= 0.5) != inside) || ((u >= 0.5) != inside);
  if (!boundary) { outColor = vec4(-1.0, -1.0, 0.0, 1.0); return; }

  // Walk along the alpha gradient to where coverage crosses 0.5. This is what
  // keeps a hairline band from stair-stepping on antialiased glyph edges.
  //
  // The step MUST be clamped. A near-threshold pixel with a shallow gradient
  // makes (0.5 - a)/gm explode — a = 0.4 with gm = 0.005 throws the seed 20px
  // away, planting a phantom contour in empty canvas that then renders a full
  // ramp blob where no letterform exists. The real crossing is within a pixel
  // of a boundary pixel by definition.
  vec2 g = vec2(r - l, u - d) * 0.5;
  float gm = length(g);
  vec2 seed = p;
  if (gm > 1e-4) {
    float step = clamp((0.5 - a) / gm, -1.5, 1.5);
    seed = p + (g / gm) * step;
  }
  outColor = vec4(seed, 0.0, 1.0);
}`;

const JFA_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSeed;
uniform vec2 uRes;
uniform float uStep;
out vec4 outColor;

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 best = vec2(-1.0);
  float bestD = 1e20;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 q = p + vec2(float(i), float(j)) * uStep;
      if (q.x < 0.0 || q.y < 0.0 || q.x >= uRes.x || q.y >= uRes.y) continue;
      vec2 s = texture(uSeed, q / uRes).xy;
      if (s.x < 0.0) continue;
      vec2 diff = p - s;
      float d = dot(diff, diff);
      if (d < bestD) { bestD = d; best = s; }
    }
  }
  outColor = vec4(best, 0.0, 1.0);
}`;

const RESOLVE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSeed;
uniform sampler2D uSrc;
uniform vec2 uRes;
out vec4 outColor;

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 uv = p / uRes;
  vec2 s = texture(uSeed, uv).xy;
  float a = texture(uSrc, uv).a;
  float far = max(uRes.x, uRes.y);
  float dist = (s.x < 0.0) ? far : min(distance(p, s), far);
  outColor = vec4((a >= 0.5) ? -dist : dist, 0.0, 0.0, 1.0);
}`;

/** Influence alone, rendered small so shape ops can weight themselves by it. */
const INFLUENCE_FRAG = `#version 300 es
precision highp float;
#define MAX_REGIONS ${MAX_REGIONS}
uniform sampler2D uCurve;
uniform sampler2D uMask;
uniform vec2 uRes;
uniform vec4 uRegionA[MAX_REGIONS];
uniform vec4 uRegionB[MAX_REGIONS];
uniform int uRegionCount;
out vec4 outColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float aspect = uRes.x / uRes.y;
  // No regions means NO effect — plain artwork. The effect is opt-in, applied
  // only where a shape or spray puts it.
  float infl = 0.0;
  {
    for (int i = 0; i < MAX_REGIONS; i++) {
      if (i >= uRegionCount) break;
      vec4 a = uRegionA[i];
      vec4 b = uRegionB[i];
      float e;
      if (b.z > 0.5) {
        float tw = 1.0 / float(MAX_REGIONS);
        float inset = 1.5 / (${MASK_TILE}.0 * float(MAX_REGIONS));
        float sx = clamp((float(i) + uv.x) * tw,
                         float(i) * tw + inset, (float(i) + 1.0) * tw - inset);
        // ALPHA, not red: the mask is white paint whose density lives in the
        // alpha channel. Canvas uploads arrive un-premultiplied, so .r is 255
        // wherever any paint exists at all — reading it makes the brush binary.
        e = texture(uMask, vec2(sx, uv.y)).a;
      } else {
        vec2 d = (uv - a.xy) * vec2(aspect, 1.0);
        float s = sin(b.y), c = cos(b.y);
        vec2 q = mat2(c, -s, s, c) * d;
        float lim = max(min(a.z, a.w), 1e-4);
        e = clamp(-sdRoundBox(q, a.zw, b.x * lim) / lim, 0.0, 1.0);
      }
      infl = max(infl, texture(uCurve, vec2(e, 0.5)).r);
    }
  }
  outColor = vec4(infl, infl, infl, 1.0);
}`;

const DRAW_FRAG = `#version 300 es
precision highp float;
#define MAX_REGIONS ${MAX_REGIONS}
uniform sampler2D uSd;
uniform sampler2D uLut;
uniform sampler2D uCurve;
uniform sampler2D uMask;
uniform sampler2D uBase;             // image-mode base artwork
uniform vec2 uRes;
uniform float uBandMax;              // ramp half-width at full influence, px
uniform float uGrain;
uniform float uLight;                // 0 = full weight, 1 = lightest touch
uniform float uHasBase;
uniform vec4 uRegionA[MAX_REGIONS];  // xy centre (uv), zw half-extents
uniform vec4 uRegionB[MAX_REGIONS];  // x corner-radius frac, y rotation, z spray
uniform int uRegionCount;
uniform vec4 uBg;                    // straight-alpha background
out vec4 outColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 uv = p / uRes;
  float aspect = uRes.x / uRes.y;

  // Influence field. Regions combine with max(). A centre dragged off-frame
  // with a large radius flattens into a directional ramp — that is how one
  // gizmo covers both the radial and the linear reference layouts.
  // No regions means NO effect — plain artwork. The effect is opt-in.
  float infl = 0.0;
  float spray = 0.0;   // sprayed density, drives the deposition mapping
  {
    for (int i = 0; i < MAX_REGIONS; i++) {
      if (i >= uRegionCount) break;
      vec4 a = uRegionA[i];
      vec4 b = uRegionB[i];

      float e;
      bool isSpray = b.z > 0.5;
      if (isSpray) {
        // Sample clamped inside the tile: clipping at composite time is not
        // enough, a linear tap can still reach a neighbour's tile.
        float tw = 1.0 / float(MAX_REGIONS);
        float inset = 1.5 / (${MASK_TILE}.0 * float(MAX_REGIONS));
        float sx = clamp((float(i) + uv.x) * tw,
                         float(i) * tw + inset, (float(i) + 1.0) * tw - inset);
        // ALPHA, not red: the mask is white paint whose density lives in the
        // alpha channel. Canvas uploads arrive un-premultiplied, so .r is 255
        // wherever any paint exists at all — reading it makes the brush binary.
        e = texture(uMask, vec2(sx, uv.y)).a;
      } else {
        vec2 d = (uv - a.xy) * vec2(aspect, 1.0);
        float s = sin(b.y), c = cos(b.y);
        vec2 q = mat2(c, -s, s, c) * d;
        float lim = max(min(a.z, a.w), 1e-4);
        // Normalising by the inradius makes this reduce exactly to a circle
        // when the box is square and fully rounded.
        e = clamp(-sdRoundBox(q, a.zw, b.x * lim) / lim, 0.0, 1.0);
      }

      // The shared curve shapes a DRAWN region's spatial falloff. A sprayed
      // mask is already a falloff, so pushing it through the curve as well
      // turns the brush into a switch (the default S maps 0.32 -> 0.06 but
      // 0.68 -> 0.90). Sprayed density is used directly, with a mild gamma
      // that gives the low end more travel.
      float w = isSpray ? pow(e, 0.72) : texture(uCurve, vec2(e, 0.5)).r;
      infl = max(infl, w);
      if (isSpray) spray = max(spray, w);
    }
  }

  float sd = texture(uSd, uv).r;

  // The silhouette's own antialiasing is computed separately from the ramp, so
  // untouched type is a clean shape with no colour on it at all.
  float coverage = clamp(0.5 - sd / 1.4, 0.0, 1.0);
  vec3 coreRgb = texture(uLut, vec2(0.0, 0.5)).rgb;
  vec4 solid = vec4(coreRgb, coverage);

  // Never narrower than a pixel while active, or the ramp aliases. NOT floored
  // globally — that would fringe every letter in the frame.
  float band = max(uBandMax * infl, 1.0);
  float t = clamp(0.5 + sd / (2.0 * band), 0.0, 1.0);

  // "Lighter" means LESS COLOURED AREA, never weaker colour. Fading a
  // saturated hue toward the near-black core is what read as muddy dilution
  // before (REBUILD.md §2.3). Instead: inside the contour the ramp reaches the
  // plain core sooner, and outside it the bleed thins so the background reads
  // through. Hues stay fully saturated at every setting.
  float alphaScale = 1.0;
  if (uLight > 0.0) {
    // 1. the artwork keeps more of its own colour: the ramp reaches the core
    //    sooner inside the contour, so less of the letter is filled
    if (t < 0.5) t *= 1.0 - 0.90 * uLight;
    // 2. the whole ramp sits lighter on what is underneath. Kept deliberately
    //    modest: §2.3 records that leaning on opacity alone reads as "diluted",
    //    so most of the lightening has to come from (1) and (3) — less area,
    //    same pigment — not from thinning the paint.
    alphaScale = 1.0 - 0.42 * uLight;
    // 3. and the outer bleed thins fastest, so it feathers into the background
    alphaScale *= 1.0 - 0.62 * uLight * smoothstep(0.5, 1.0, t);
  }

  vec4 c;
  if (uHasBase > 0.5) {
    // Image mode: the photograph is the artwork. The mask only says WHERE the
    // effect goes, so the silhouette is never painted as a solid fill — that
    // would bury the photo under core colour. Only the rim is drawn, fading
    // out toward the interior so the subject reads through.
    c = texture(uLut, vec2(t, 0.5));
    c.a *= smoothstep(0.0, 0.02, infl) * smoothstep(0.0, 0.35, t) * alphaScale;
  } else {
    // ONE colour path for drawn and sprayed alike. Lightness is expressed as
    // a NARROWER band (band = bandMax * infl above), never as colour faded
    // toward the core — lerping a saturated hue toward near-black is what
    // produced muddy grey. Measured references: full saturation over small
    // coverage (REBUILD.md §2.3).
    vec4 ramp = texture(uLut, vec2(t, 0.5));
    ramp.a *= alphaScale;
    c = mix(solid, ramp, smoothstep(0.0, 0.02, infl));
  }

  // Composite source-over in straight alpha.
  vec4 under = uBg;
  if (uHasBase > 0.5) {
    vec4 baseTex = texture(uBase, uv);
    float ua = baseTex.a + uBg.a * (1.0 - baseTex.a);
    vec3 urgb = ua > 0.0
      ? (baseTex.rgb * baseTex.a + uBg.rgb * uBg.a * (1.0 - baseTex.a)) / ua
      : vec3(0.0);
    under = vec4(urgb, ua);
  }

  float oa = c.a + under.a * (1.0 - c.a);
  vec3 rgb = oa > 0.0
    ? (c.rgb * c.a + under.rgb * under.a * (1.0 - c.a)) / oa
    : vec3(0.0);

  // Grain is keyed to normalised coordinates so an export at 4x scales the
  // grain with the image instead of turning it into fine noise.
  if (uGrain > 0.0) {
    float n = hash(floor(uv * vec2(aspect, 1.0) * 1400.0)) - 0.5;
    rgb = clamp(rgb + n * uGrain * oa, 0.0, 1.0);
  }

  outColor = vec4(rgb, oa);
}`;

/**
 * Optional finishing bloom. Only the CHROMA of the coloured band is bloomed —
 * the silhouette itself is excluded, so the type stays crisp while the ramp
 * gains an optical glow. Separable, and skipped entirely when the amount is 0.
 */
const BLOOM_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBlur;   // pass 2 only
uniform vec2 uRes;
uniform vec2 uDir;
uniform float uRadius;
uniform float uAmount;
uniform int uPass;         // 0 = extract+blur H, 1 = blur V + composite
out vec4 outColor;

void main() {
  vec2 p = gl_FragCoord.xy;
  float stride = max(uRadius / 6.0, 1.0);
  float sigma2 = uRadius * uRadius * 0.25 + 1e-4;
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = -6; i <= 6; i++) {
    float o = float(i) * stride;
    float w = exp(-0.5 * o * o / sigma2);
    vec2 q = clamp(p + uDir * o, vec2(0.5), uRes - 0.5) / uRes;
    vec3 s = (uPass == 0 ? texture(uScene, q).rgb : texture(uBlur, q).rgb);
    if (uPass == 0) {
      // chroma only: how far the pixel is from neutral
      float mx = max(s.r, max(s.g, s.b));
      float mn = min(s.r, min(s.g, s.b));
      s *= smoothstep(0.10, 0.45, mx - mn);
    }
    sum += s * w;
    wsum += w;
  }
  vec3 blurred = sum / wsum;

  if (uPass == 0) { outColor = vec4(blurred, 1.0); return; }

  vec4 scene = texture(uScene, p / uRes);
  // screen blend, so the glow adds light without clipping
  vec3 glow = blurred * uAmount;
  vec3 rgb = 1.0 - (1.0 - scene.rgb) * (1.0 - clamp(glow, 0.0, 1.0));
  outColor = vec4(mix(scene.rgb, rgb, scene.a > 0.0 ? 1.0 : 0.0), scene.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

function program(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

type Target = { fbo: WebGLFramebuffer; tex: WebGLTexture };

export type DrawParams = {
  /** Ramp half-width in px at full influence, at the current resolution. */
  bandMax: number;
  /** Silhouette blur radius in px at full influence. 0 = off. */
  melt: number;
  /** 0..1 */
  grain: number;
  /** 0..1 — lighter touch: less coloured area, same saturation. */
  light: number;
  /** 0..1 optical bloom on the coloured band only. 0 = pass skipped. */
  bloom: number;
  /** vec4 per region: centre x, y (uv), half-extents x, y (height units). */
  regionsA: Float32Array;
  /** vec4 per region: corner-radius fraction, rotation (rad), spray flag. */
  regionsB: Float32Array;
  regionCount: number;
  background: [number, number, number, number];
  hasBase: boolean;
};

/** Influence is low-frequency; a small target is plenty and keeps melt cheap. */
const INFLUENCE_SIZE = 256;

export class Engine {
  readonly gl: WebGL2RenderingContext;
  private progMelt: WebGLProgram;
  private progSeed: WebGLProgram;
  private progJfa: WebGLProgram;
  private progResolve: WebGLProgram;
  private progInfluence: WebGLProgram;
  private progDraw: WebGLProgram;
  private progBloom: WebGLProgram;
  private vao: WebGLVertexArrayObject;

  private srcTex: WebGLTexture;
  private baseTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private curveTex: WebGLTexture;
  private maskTex: WebGLTexture;

  private ping: Target | null = null;
  private pong: Target | null = null;
  private sd: Target | null = null;
  private melted: Target | null = null;
  private influence: Target | null = null;
  private scene: Target | null = null;
  private bloomTmp: Target | null = null;

  private width = 0;
  private height = 0;
  private fieldDirty = true;
  /** Shape ops change the field, so the cache key includes them. */
  private fieldKey = '';

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;

    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('EXT_color_buffer_float is required for the distance field.');
    }

    this.progMelt = program(gl, MELT_FRAG);
    this.progSeed = program(gl, SEED_FRAG);
    this.progJfa = program(gl, JFA_FRAG);
    this.progResolve = program(gl, RESOLVE_FRAG);
    this.progInfluence = program(gl, INFLUENCE_FRAG);
    this.progDraw = program(gl, DRAW_FRAG);
    this.progBloom = program(gl, BLOOM_FRAG);
    this.vao = gl.createVertexArray()!;

    this.srcTex = this.makeSampledTexture(gl.NEAREST);
    this.baseTex = this.makeSampledTexture(gl.LINEAR);
    this.lutTex = this.makeSampledTexture(gl.LINEAR);
    this.curveTex = this.makeSampledTexture(gl.LINEAR);
    this.maskTex = this.makeSampledTexture(gl.LINEAR);
  }

  private makeSampledTexture(filter: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private makeTarget(
    w: number, h: number, internal: number, format: number, type: number,
  ): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
    // 32-bit float targets are NOT filterable in core WebGL2 (that needs
    // OES_texture_float_linear). Sampling them LINEAR returns garbage, which
    // flattens the whole distance field to zero.
    const filter = type === gl.FLOAT ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`could not allocate a ${w}x${h} buffer — try a smaller export scale`);
    }
    return { fbo, tex };
  }

  private destroyTarget(t: Target | null) {
    if (!t) return;
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
  }

  resize(w: number, h: number) {
    if (w === this.width && h === this.height) return;
    const gl = this.gl;
    this.width = w;
    this.height = h;
    gl.canvas.width = w;
    gl.canvas.height = h;
    for (const t of [this.ping, this.pong, this.sd, this.melted, this.influence,
                     this.scene, this.bloomTmp]) {
      this.destroyTarget(t);
    }
    // Seeds only need two channels, but RG32F silently fails to accept writes
    // on some drivers even though the framebuffer reports COMPLETE (measured:
    // R32F wrote fine, RG32F stayed zero). RGBA32F is reliably renderable.
    this.ping = this.makeTarget(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.pong = this.makeTarget(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT);
    this.sd = this.makeTarget(w, h, gl.R32F, gl.RED, gl.FLOAT);
    this.melted = this.makeTarget(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    this.influence = this.makeTarget(
      INFLUENCE_SIZE, INFLUENCE_SIZE, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE,
    );
    this.scene = this.makeTarget(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    this.bloomTmp = this.makeTarget(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    this.fieldDirty = true;
  }

  get renderWidth() { return this.width; }
  get renderHeight() { return this.height; }

  /**
   * Uploads always target a scratch unit. Binding on whatever unit happens to
   * be active leaks state between calls and silently repoints samplers.
   */
  private bindForUpload(tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  private uploadImage(tex: WebGLTexture, src: TexImageSource) {
    const gl = this.gl;
    this.bindForUpload(tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  /** Upload the silhouette. Only its alpha channel is read. */
  setSource(src: TexImageSource) {
    this.uploadImage(this.srcTex, src);
    this.fieldDirty = true;
  }

  /** Image-mode base artwork, composited under the effect. */
  setBase(src: TexImageSource) {
    this.uploadImage(this.baseTex, src);
  }

  private setRamp(tex: WebGLTexture, data: Uint8Array, rows: number) {
    const gl = this.gl;
    this.bindForUpload(tex);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, data.length / 4 / rows, rows, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, data,
    );
  }

  setLut(data: Uint8Array) {
    this.setRamp(this.lutTex, data, 1);
  }

  /** One shared falloff curve (v1). */
  setCurve(data: Uint8Array) {
    this.setRamp(this.curveTex, data, 1);
  }

  /** Spray-mask atlas: MAX_REGIONS square tiles in a row. */
  setMask(src: TexImageSource) {
    this.uploadImage(this.maskTex, src);
    this.fieldDirty = true;
  }

  private bindTex(prog: WebGLProgram, name: string, unit: number, tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, name), unit);
  }

  private setRegionUniforms(prog: WebGLProgram, params: DrawParams) {
    const gl = this.gl;
    gl.uniform4fv(gl.getUniformLocation(prog, 'uRegionA'), params.regionsA);
    gl.uniform4fv(gl.getUniformLocation(prog, 'uRegionB'), params.regionsB);
    gl.uniform1i(gl.getUniformLocation(prog, 'uRegionCount'), params.regionCount);
  }

  /** Influence at low resolution, so the melt pass can weight itself by it. */
  private buildInfluence(params: DrawParams) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.influence!.fbo);
    gl.viewport(0, 0, INFLUENCE_SIZE, INFLUENCE_SIZE);
    gl.useProgram(this.progInfluence);
    gl.uniform2f(
      gl.getUniformLocation(this.progInfluence, 'uRes'),
      INFLUENCE_SIZE, INFLUENCE_SIZE,
    );
    this.setRegionUniforms(this.progInfluence, params);
    this.bindTex(this.progInfluence, 'uCurve', 0, this.curveTex);
    this.bindTex(this.progInfluence, 'uMask', 1, this.maskTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Stages 2-3: shape ops on the silhouette, then the field rebuilt from the
   * distorted contour. Cached while the silhouette and shape params hold.
   */
  private buildField(params: DrawParams) {
    const gl = this.gl;
    const { width: w, height: h } = this;
    const res = new Float32Array([w, h]);

    // --- stage 2: melt on the silhouette alpha (never on the field) ---
    let shape = this.srcTex;
    if (params.melt > 0.35) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.melted!.fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(this.progMelt);
      gl.uniform2fv(gl.getUniformLocation(this.progMelt, 'uRes'), res);
      gl.uniform1f(gl.getUniformLocation(this.progMelt, 'uMelt'), params.melt);
      this.bindTex(this.progMelt, 'uSrc', 0, this.srcTex);
      this.bindTex(this.progMelt, 'uInfl', 1, this.influence!.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      shape = this.melted!.tex;
    }

    // --- stage 3: seed -> jump flood -> signed distance ---
    gl.viewport(0, 0, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ping!.fbo);
    gl.useProgram(this.progSeed);
    gl.uniform2fv(gl.getUniformLocation(this.progSeed, 'uRes'), res);
    this.bindTex(this.progSeed, 'uSrc', 0, shape);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.useProgram(this.progJfa);
    gl.uniform2fv(gl.getUniformLocation(this.progJfa, 'uRes'), res);
    const stepLoc = gl.getUniformLocation(this.progJfa, 'uStep');
    let src = this.ping!;
    let dst = this.pong!;
    for (let step = 2 ** (Math.ceil(Math.log2(Math.max(w, h))) - 1); step >= 1; step /= 2) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      this.bindTex(this.progJfa, 'uSeed', 0, src.tex);
      gl.uniform1f(stepLoc, step);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      [src, dst] = [dst, src];
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sd!.fbo);
    gl.useProgram(this.progResolve);
    gl.uniform2fv(gl.getUniformLocation(this.progResolve, 'uRes'), res);
    this.bindTex(this.progResolve, 'uSeed', 0, src.tex);
    this.bindTex(this.progResolve, 'uSrc', 1, shape);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  render(params: DrawParams) {
    const gl = this.gl;
    const { width: w, height: h } = this;
    if (!w || !h || !this.ping) return;

    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // Influence feeds the melt pass, so it is built first and every frame —
    // it is a single 256x256 pass.
    this.buildInfluence(params);

    // Shape ops change the field, so they participate in its cache key.
    const key = `${params.melt.toFixed(2)}|${params.regionCount}|${params.regionsA.join()}|${params.regionsB.join()}`;
    if (this.fieldDirty || key !== this.fieldKey) {
      this.buildField(params);
      this.fieldDirty = false;
      this.fieldKey = key;
    }

    // With bloom off the draw goes straight to the canvas, so the finishing
    // path cannot perturb a single pixel.
    const useBloom = params.bloom > 0.001;
    gl.bindFramebuffer(gl.FRAMEBUFFER, useBloom ? this.scene!.fbo : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progDraw);
    gl.uniform2f(gl.getUniformLocation(this.progDraw, 'uRes'), w, h);
    gl.uniform1f(gl.getUniformLocation(this.progDraw, 'uBandMax'), params.bandMax);
    gl.uniform1f(gl.getUniformLocation(this.progDraw, 'uGrain'), params.grain);
    gl.uniform1f(gl.getUniformLocation(this.progDraw, 'uLight'), params.light);
    gl.uniform1f(gl.getUniformLocation(this.progDraw, 'uHasBase'), params.hasBase ? 1 : 0);
    gl.uniform4fv(gl.getUniformLocation(this.progDraw, 'uBg'), new Float32Array(params.background));
    this.setRegionUniforms(this.progDraw, params);
    this.bindTex(this.progDraw, 'uSd', 0, this.sd!.tex);
    this.bindTex(this.progDraw, 'uLut', 1, this.lutTex);
    this.bindTex(this.progDraw, 'uCurve', 2, this.curveTex);
    this.bindTex(this.progDraw, 'uMask', 3, this.maskTex);
    this.bindTex(this.progDraw, 'uBase', 4, this.baseTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (!useBloom) return;

    const res = new Float32Array([w, h]);
    const radius = Math.max(2, Math.min(w, h) * 0.02);
    gl.useProgram(this.progBloom);
    gl.uniform2fv(gl.getUniformLocation(this.progBloom, 'uRes'), res);
    gl.uniform1f(gl.getUniformLocation(this.progBloom, 'uRadius'), radius);
    gl.uniform1f(gl.getUniformLocation(this.progBloom, 'uAmount'), params.bloom);

    // pass 0: extract chroma + blur horizontally. uBlur must NOT point at the
    // target being written — binding a texture that is also the render target
    // is a feedback loop and the draw becomes undefined (measured: it silently
    // produced nothing).
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomTmp!.fbo);
    gl.uniform1i(gl.getUniformLocation(this.progBloom, 'uPass'), 0);
    gl.uniform2f(gl.getUniformLocation(this.progBloom, 'uDir'), 1, 0);
    this.bindTex(this.progBloom, 'uScene', 0, this.scene!.tex);
    this.bindTex(this.progBloom, 'uBlur', 1, this.scene!.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // pass 1: blur vertically and screen it back over the scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.uniform1i(gl.getUniformLocation(this.progBloom, 'uPass'), 1);
    gl.uniform2f(gl.getUniformLocation(this.progBloom, 'uDir'), 0, 1);
    this.bindTex(this.progBloom, 'uScene', 0, this.scene!.tex);
    this.bindTex(this.progBloom, 'uBlur', 1, this.bloomTmp!.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
