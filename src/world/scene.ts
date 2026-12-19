import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  GridHelper,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { mulberry32 } from '../ai/planner';
import { glowSprite } from './textures';

export interface Stage {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  composer: EffectComposer;
  update(time: number): void;
  resize(): void;
}

function sky(): Mesh {
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vDir;
      void main() {
        float h = vDir.y * 0.5 + 0.5;
        vec3 bottom = vec3(0.12, 0.0, 0.25);
        vec3 mid = vec3(0.55, 0.05, 0.55);
        vec3 top = vec3(0.02, 0.02, 0.18);
        vec3 col = mix(bottom, mid, smoothstep(0.35, 0.55, h));
        col = mix(col, top, smoothstep(0.55, 0.95, h));
        float a = atan(vDir.z, vDir.x);
        float rays = 0.5 + 0.5 * sin(a * 12.0 + uTime * 0.3);
        col += vec3(0.25, 0.05, 0.2) * rays * smoothstep(0.45, 0.6, h) * (1.0 - smoothstep(0.6, 0.85, h));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  return new Mesh(new SphereGeometry(900, 32, 16), material);
}

function stars(): Points {
  const rand = mulberry32(99);
  const pts: number[] = [];
  const colors: number[] = [];
  const palette = ['#ffffff', '#ff7af2', '#7af5ff', '#fff27a'].map((c) => new Color(c));
  for (let i = 0; i < 900; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(rand() * 0.9 + 0.1);
    const r = 600 + rand() * 200;
    pts.push(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
    const c = palette[Math.floor(rand() * palette.length)];
    colors.push(c.r, c.g, c.b);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pts, 3));
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return new Points(
    geo,
    new PointsMaterial({
      size: 5,
      map: glowSprite(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  );
}

export function createStage(container: HTMLElement): Stage {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.5, 3000);

  const skyMesh = sky();
  scene.add(skyMesh, stars());

  scene.add(new HemisphereLight('#ffd6ff', '#3a0a5a', 0.9));
  const sun = new DirectionalLight('#fff3dd', 2.1);
  sun.position.set(40, 120, 60);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -70;
  sc.right = 70;
  sc.top = 70;
  sc.bottom = -70;
  sc.near = 10;
  sc.far = 300;
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  // Second key light so the CPU board (facing -z) is as readable as the player's.
  const back = new DirectionalLight('#fff3dd', 1.6);
  back.position.set(-40, 120, -60);
  scene.add(back);
  const rim = new DirectionalLight('#7af5ff', 0.6);
  rim.position.set(-80, 40, -60);
  scene.add(rim);

  // Floor: dark glossy disc with a neon grid and glowing rings.
  const floor = new Mesh(
    new CircleGeometry(260, 64),
    new MeshStandardMaterial({ color: '#1a0630', roughness: 0.85, metalness: 0 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const grid = new GridHelper(520, 52, '#ff2fa8', '#5d1d9e');
  grid.position.y = 0.05;
  scene.add(grid);
  const rings: Mesh[] = [];
  ['#19e6ff', '#ff2fa8', '#ffe600'].forEach((c, i) => {
    const ring = new Mesh(
      new RingGeometry(70 + i * 22, 71.2 + i * 22, 96),
      new MeshStandardMaterial({ color: '#000', emissive: c, emissiveIntensity: 2.2 }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.1 + i * 0.01;
    scene.add(ring);
    rings.push(ring);
  });

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new Vector2(1, 1), 0.45, 0.45, 0.93);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    bloom.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = w < h ? 60 : 50;
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener('resize', resize);

  return {
    renderer,
    scene,
    camera,
    composer,
    resize,
    update(time: number) {
      (skyMesh.material as ShaderMaterial).uniforms.uTime.value = time;
      rings.forEach((r, i) => {
        const s = 1 + Math.sin(time * 1.5 + i) * 0.02;
        r.scale.set(s, s, s);
      });
    },
  };
}
