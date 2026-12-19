import type { DifficultyKey } from '../ai/planner';
import { CPU, PLAYER, type Side } from '../world/layout';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el;
}

const HASHTAG = 'ジャンプ台おはじき将棋';

/** The game's address without query or hash. */
function pageUrl(): string {
  return location.origin + location.pathname;
}

const FIRST_KEY = 'ohajiki-first';

/** Who moves first, remembered between visits. */
function loadFirst(): Side {
  try {
    return localStorage.getItem(FIRST_KEY) === String(CPU) ? CPU : PLAYER;
  } catch {
    return PLAYER;
  }
}

function saveFirst(first: Side): void {
  try {
    localStorage.setItem(FIRST_KEY, String(first));
  } catch {
    // Storage may be unavailable (private mode); the choice just is not remembered.
  }
}

export type ResultKind = 'win' | 'lose' | 'draw';

/** Thin wrapper around the static DOM in index.html. */
export class Hud {
  private readonly hud = $('hud');
  private readonly title = $('title');
  private readonly result = $('result');
  private readonly banner = $('turn-banner');
  private readonly power = $('power');
  private readonly powerFill = $('power-fill');
  private readonly powerValue = $('power-value');
  private readonly thinkingEl = $('thinking');
  private readonly hint = $('hint');
  private readonly counts = [$('count-player'), $('count-cpu')];
  private readonly soundBtn = $('btn-sound');
  private brag = '';

  onStart: (opponent: DifficultyKey | 'human', first: Side) => void = () => {};
  private first: Side = loadFirst();
  onAgain: () => void = () => {};
  onTitle: () => void = () => {};
  onSound: () => void = () => {};

  constructor() {
    this.title.querySelectorAll<HTMLButtonElement>('[data-difficulty]').forEach((b) => {
      b.disabled = true;
      b.addEventListener('click', () => this.onStart(b.dataset.difficulty as DifficultyKey | 'human', this.first));
    });
    const orderButtons = this.title.querySelectorAll<HTMLButtonElement>('[data-first]');
    const showOrder = () => orderButtons.forEach((b) => b.classList.toggle('selected', Number(b.dataset.first) === this.first));
    orderButtons.forEach((b) =>
      b.addEventListener('click', () => {
        this.first = Number(b.dataset.first) === CPU ? CPU : PLAYER;
        saveFirst(this.first);
        showOrder();
      }),
    );
    showOrder();
    $('btn-again').addEventListener('click', () => this.onAgain());
    $('btn-title').addEventListener('click', () => this.onTitle());
    const result = () => `ジャンプ台おはじき将棋で${this.brag}`;
    this.wireShare('btn-post', 'btn-share', result);
    // From the title screen the link card and hashtag say it all.
    this.wireShare('btn-title-post', 'btn-title-share', () => '');
    $('btn-retire').addEventListener('click', () => this.onTitle());
    this.soundBtn.addEventListener('click', () => this.onSound());
  }

  ready(): void {
    $('loading').classList.add('hidden');
    this.title.querySelectorAll<HTMLButtonElement>('[data-difficulty]').forEach((b) => (b.disabled = false));
  }

  showTitle(): void {
    this.title.classList.remove('hidden');
    this.result.classList.add('hidden');
    this.hud.classList.add('hidden');
  }

  showGame(): void {
    this.title.classList.add('hidden');
    this.result.classList.add('hidden');
    this.hud.classList.remove('hidden');
  }

  setTurn(text: string, cpu: boolean): void {
    this.banner.textContent = text;
    this.banner.classList.toggle('cpu', cpu);
    this.banner.classList.remove('pop');
    void this.banner.offsetWidth;
    this.banner.classList.add('pop');
  }

  setHint(text: string | null): void {
    if (text === null) {
      this.hint.classList.add('hidden');
    } else {
      this.hint.innerHTML = text;
      this.hint.classList.remove('hidden');
    }
  }

  setPower(p: number | null, charging = false): void {
    this.power.classList.toggle('hidden', p === null);
    this.power.classList.toggle('charging', charging);
    if (p !== null) {
      this.powerFill.style.height = `${Math.round(p * 100)}%`;
      this.powerValue.textContent = `${Math.round(p * 100)}%`;
    }
  }

  thinking(on: boolean): void {
    this.thinkingEl.classList.toggle('hidden', !on);
  }

  /** Score labels: "YOU"/"CPU", or "1P"/"2P" in a two-player match. */
  setLabels([near, far]: [string, string]): void {
    $('label-player').textContent = `${near} のこり`;
    $('label-cpu').textContent = `${far} のこり`;
  }

  setCounts(player: number, cpu: number): void {
    [player, cpu].forEach((n, i) => {
      const el = this.counts[i];
      if (el.textContent !== String(n)) {
        el.textContent = String(n);
        el.classList.remove('bump');
        void el.offsetWidth;
        el.classList.add('bump');
      }
    });
  }

  /** Hooks up an X post button and an OS share-sheet button (removed where unsupported). */
  private wireShare(postId: string, shareId: string, text: () => string): void {
    $(postId).addEventListener('click', () => {
      const body = text();
      const q = new URLSearchParams({ ...(body ? { text: `${body}\n` } : {}), url: pageUrl(), hashtags: HASHTAG });
      window.open(`https://x.com/intent/post?${q}`, '_blank', 'noopener');
    });
    const share = $(shareId);
    if (typeof navigator.share !== 'function') {
      share.remove();
      return;
    }
    share.addEventListener('click', () => {
      // A rejection only means the user dismissed the sheet.
      navigator.share({ title: document.title, text: `${text()} #${HASHTAG}`.trim(), url: pageUrl() }).catch(() => undefined);
    });
  }

  /** Small diagnostic line in the corner (`?debug`). */
  setDebug(text: string): void {
    let el = document.getElementById('debug-line');
    if (!el) {
      el = document.createElement('div');
      el.id = 'debug-line';
      el.className = 'debug-line';
      document.body.appendChild(el);
    }
    el.textContent = text;
  }

  setMuted(m: boolean): void {
    this.soundBtn.textContent = m ? '🔇' : '🔊';
  }

  /** `brag` is the result line of the share post. */
  showResult(kind: ResultKind, sub: string, brag: string): void {
    this.brag = brag;
    const text = $('result-text');
    text.className = `result-text ${kind}`;
    text.textContent = kind === 'win' ? 'WIN!!' : kind === 'lose' ? 'LOSE...' : 'DRAW!';
    $('result-sub').textContent = sub;
    this.result.classList.remove('hidden');
    this.setPower(null);
    this.thinking(false);
  }
}
