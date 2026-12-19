import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Points,
  ShaderMaterial,
  type Scene,
  Vector3,
} from 'three';
import { glowSprite } from '../world/textures';

const MAX = 6000;

export interface BurstOptions {
  count: number;
  colors: readonly (Color | string)[];
  speed: number;
  size?: number;
  life?: number;
  gravity?: number;
  /** Bias added to every velocity (e.g. upward fountain). */
  bias?: Vector3;
  drag?: number;
}

/** Pooled additive point particles: sparks, explosions, confetti, trails, fireworks. */
export class Particles {
  private readonly pos = new Float32Array(MAX * 3);
  private readonly col = new Float32Array(MAX * 3);
  private readonly size = new Float32Array(MAX);
  private readonly alpha = new Float32Array(MAX);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX);
  private readonly maxLife = new Float32Array(MAX);
  private readonly grav = new Float32Array(MAX);
  private readonly drag = new Float32Array(MAX);
  private readonly baseSize = new Float32Array(MAX);
  private cursor = 0;
  private readonly geo = new BufferGeometry();
  readonly points: Points;

  constructor(scene: Scene) {
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new BufferAttribute(this.col, 3));
    this.geo.setAttribute('size', new BufferAttribute(this.size, 1));
    this.geo.setAttribute('alpha', new BufferAttribute(this.alpha, 1));
    const material = new ShaderMaterial({
      uniforms: { uMap: { value: glowSprite() }, uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute float alpha;
        attribute vec3 color;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = alpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          gl_FragColor = vec4(vColor * 2.0, t.a * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.points = new Points(this.geo, material);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  burst(at: Vector3, opts: BurstOptions): void {
    const colors = opts.colors.map((c) => (c instanceof Color ? c : new Color(c)));
    for (let n = 0; n < opts.count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX;
      // Uniform direction on a sphere.
      const u = Math.random() * 2 - 1;
      const t = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const s = opts.speed * (0.35 + Math.random() * 0.65);
      const b = opts.bias;
      this.vel[i * 3] = r * Math.cos(t) * s + (b?.x ?? 0);
      this.vel[i * 3 + 1] = u * s + (b?.y ?? 0);
      this.vel[i * 3 + 2] = r * Math.sin(t) * s + (b?.z ?? 0);
      this.pos[i * 3] = at.x;
      this.pos[i * 3 + 1] = at.y;
      this.pos[i * 3 + 2] = at.z;
      const c = colors[Math.floor(Math.random() * colors.length)];
      this.col[i * 3] = c.r;
      this.col[i * 3 + 1] = c.g;
      this.col[i * 3 + 2] = c.b;
      const life = (opts.life ?? 1) * (0.6 + Math.random() * 0.4);
      this.life[i] = life;
      this.maxLife[i] = life;
      this.baseSize[i] = (opts.size ?? 1.5) * (0.6 + Math.random() * 0.8);
      this.grav[i] = opts.gravity ?? 0;
      this.drag[i] = opts.drag ?? 1.5;
    }
  }

  update(dt: number): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= k;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt;
      this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const f = Math.max(0, this.life[i] / this.maxLife[i]);
      this.alpha[i] = Math.min(1, f * 1.6);
      this.size[i] = this.baseSize[i] * (0.4 + 0.6 * f);
    }
    for (const name of ['position', 'color', 'size', 'alpha']) {
      (this.geo.getAttribute(name) as BufferAttribute).needsUpdate = true;
    }
  }
}

export const RAINBOW = ['#ff2fa8', '#ffe600', '#19e6ff', '#7dff3a', '#ff7a00', '#b55cff'];
