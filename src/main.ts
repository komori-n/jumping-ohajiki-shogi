import '@fontsource/noto-serif-jp/900.css';
import '@fontsource/dela-gothic-one/400.css';
import './style.css';
import { Sfx } from './fx/audio';
import { CameraRig } from './fx/cameraRig';
import { Popups } from './fx/popups';
import { Game } from './game/controller';
import { PIECE_SPECS } from './game/pieces';
import { Slingshot } from './input/slingshot';
import { Hud } from './ui/hud';
import { initPhysics } from './world/physics';
import { buildTable } from './world/models/table';
import { createStage } from './world/scene';
import { FONT_FAMILY } from './world/textures';

async function loadFont(): Promise<void> {
  const glyphs = Object.values(PIECE_SPECS)
    .map((s) => s.front + s.back)
    .join('') + '玉★';
  try {
    await Promise.race([
      document.fonts.load(`900 64px ${FONT_FAMILY}`, glyphs),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  } catch {
    // Fall back to whatever serif font the system has.
  }
}

async function main(): Promise<void> {
  const hud = new Hud();
  const container = document.getElementById('stage')!;
  const [R] = await Promise.all([initPhysics(), loadFont()]);

  const stage = createStage(container);
  stage.scene.add(buildTable());
  const rig = new CameraRig(stage.camera, stage.renderer.domElement);
  const sfx = new Sfx();
  const popups = new Popups(document.getElementById('fx-layer')!, stage.camera);
  const game = new Game(R, stage, rig, hud, sfx, popups);
  game.showcase();
  rig.setView('side');

  const slingshot = new Slingshot(stage.renderer.domElement, stage.camera, stage.scene, {
    selectable: () => game.selectable(),
    onAim: (p, charging) => game.aimPower(p, charging),
    onFire: (id, dir, power) => game.fire(id, dir, power),
    onCancel: () => game.aimPower(null),
    predict: (id, dir, power) => game.predict(id, dir, power),
    setOrbitEnabled: (on) => {
      rig.controls.enabled = on;
    },
  }, sfx);
  rig.controls.addEventListener('start', () => rig.cancelAuto());
  window.addEventListener('resize', () => rig.setView(rig.view));

  hud.onStart = (opponent, first) => {
    sfx.unlock();
    game.start({ opponent, first });
  };
  hud.onAgain = () => game.start(game.currentConfig);
  hud.onTitle = () => {
    game.showcase();
    hud.showTitle();
    rig.setView('side');
  };
  hud.onSound = () => {
    sfx.unlock();
    sfx.setMuted(!sfx.muted);
    hud.setMuted(sfx.muted);
  };
  hud.ready();

  // Debug hooks for automated browser checks.
  Object.assign(window, {
    game,
    projectPiece: (id: number) => {
      const m = stage.scene.getObjectById(game.meshId(id));
      if (!m) return null;
      const p = m.position.clone().project(stage.camera);
      const rect = stage.renderer.domElement.getBoundingClientRect();
      return { x: rect.left + (p.x * 0.5 + 0.5) * rect.width, y: rect.top + (-p.y * 0.5 + 0.5) * rect.height };
    },
  });

  let last = performance.now();
  let t = 0;
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt;
    game.update(dt);
    slingshot.tick(dt);
    rig.update(dt);
    stage.update(t);
    rig.beginShake();
    stage.composer.render(dt);
    rig.endShake();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void main();
