import type { DifficultyKey } from '../ai/planner';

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

  onStart: (d: DifficultyKey) => void = () => {};
  onAgain: () => void = () => {};
  onTitle: () => void = () => {};
  onView: () => void = () => {};
  onSound: () => void = () => {};

  constructor() {
    this.title.querySelectorAll<HTMLButtonElement>('[data-difficulty]').forEach((b) => {
      b.disabled = true;
      b.addEventListener('click', () => this.onStart(b.dataset.difficulty as DifficultyKey));
    });
    $('btn-again').addEventListener('click', () => this.onAgain());
    $('btn-title').addEventListener('click', () => this.onTitle());
    $('btn-post').addEventListener('click', () => this.post());
    const share = $('btn-share');
    if (typeof navigator.share === 'function') share.addEventListener('click', () => void this.share());
    else share.remove();
    $('btn-retire').addEventListener('click', () => this.onTitle());
    $('btn-view').addEventListener('click', () => this.onView());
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

  /** Opens the X (Twitter) post composer with the result. */
  private post(): void {
    const q = new URLSearchParams({ text: `${this.shareText()}\n`, url: pageUrl(), hashtags: HASHTAG });
    window.open(`https://x.com/intent/post?${q}`, '_blank', 'noopener');
  }

  /** The OS share sheet (mobile browsers). */
  private async share(): Promise<void> {
    try {
      await navigator.share({ title: document.title, text: `${this.shareText()} #${HASHTAG}`, url: pageUrl() });
    } catch {
      // Dismissed by the user.
    }
  }

  private shareText(): string {
    return `ジャンプ台おはじき将棋で${this.brag}`;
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
