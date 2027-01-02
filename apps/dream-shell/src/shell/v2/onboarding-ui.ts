/**
 * 壳层 v2 · 新书二选一与起点引导 5 步界面（FR-07 / FR-08）。
 *
 * 顶栏 + 图标轨 + 状态栏可见，无章节侧栏；状态栏显示「第 N 步 / 共 5 步 · 写入前不落库」。
 * 右栏「AI 帮你想」产出紫标草稿，点采纳才写入左栏字段。
 */
import {
  createOnboardingStore,
  templateSuggestions,
  type OnboardingStep,
} from './onboarding.js';

export interface OnboardingUiOptions {
  root: HTMLElement;
  store?: ReturnType<typeof createOnboardingStore>;
  onStartTree(): void | Promise<void>;
  onDirectWrite(): void | Promise<void>;
  onCancel(): void;
  onWrite(draft: ReturnType<ReturnType<typeof createOnboardingStore>['get']>): Promise<{ ok: boolean; error?: string }>;
  onStatus?(text: string | null): void;
}

const STEP_TITLES: Record<OnboardingStep, string> = {
  1: '世界初成',
  2: '人物',
  3: '地图',
  4: '规划前几章',
  5: '确认写入',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

export function mountOnboardingUi(options: OnboardingUiOptions) {
  const root = options.root;
  const store = options.store ?? createOnboardingStore();
  let mode: 'closed' | 'choice' | 'guide' = 'closed';
  let errorText: string | null = null;
  let writing = false;

  function close(): void {
    mode = 'closed';
    errorText = null;
    root.hidden = true;
    root.replaceChildren();
    document.body.removeAttribute('data-newbook');
    document.body.removeAttribute('data-onboarding');
    options.onStatus?.(null);
    options.onCancel();
  }

  function renderChoice(): void {
    mode = 'choice';
    document.body.dataset.newbook = 'true';
    root.hidden = false;
    options.onStatus?.('未命名新书 · 选择起点');
    const cardA = el('button', { type: 'button', class: 'v2-choice-card', id: 'v2NewTree' },
      el('div', { class: 'v2-choice-title', text: '从世界树开始' }, el('span', { class: 'v2-choice-rec', text: '推荐' })),
      el('div', { class: 'v2-choice-desc', text: '用 5 步定下世界、人物、地图和前几章，写完落到世界树，随时分岔。' }),
    );
    const cardB = el('button', { type: 'button', class: 'v2-choice-card', id: 'v2NewDirect' },
      el('div', { class: 'v2-choice-title', text: '直接写' }),
      el('div', { class: 'v2-choice-desc', text: '不建树、不打断，直接进空白第 1 章；写满 100 字会自动出现「起点」节点。' }),
    );
    cardA.addEventListener('click', () => {
      store.patch({ step: 1 });
      renderGuide();
    });
    cardB.addEventListener('click', () => {
      root.hidden = true;
      document.body.removeAttribute('data-newbook');
      options.onStatus?.(null);
      void options.onDirectWrite();
    });
    root.replaceChildren(el('div', { class: 'v2-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '新建作品' },
      el('h2', { text: '未命名新书' }),
      el('p', { class: 'v2-lead', text: '想怎么开始？选一个，随时可以改。' }),
      el('div', { class: 'v2-choice-grid' }, cardA, cardB),
      el('div', { class: 'v2-modal-actions' },
        el('button', { type: 'button', class: 'v2-btn v2-btn-ghost', id: 'v2NewCancel', text: '先不建' }),
      ),
    ));
    root.querySelector('#v2NewCancel')?.addEventListener('click', close);
  }

  function renderGuide(): void {
    mode = 'guide';
    document.body.dataset.newbook = 'true';
    document.body.dataset.onboarding = 'true';
    root.hidden = false;
    const draft = store.get();
    const step = draft.step;
    options.onStatus?.(`第 ${step} 步 / 共 5 步 · 写入前不落库`);

    const stepsBar = el('div', { class: 'v2-steps' });
    ([1, 2, 3, 4, 5] as OnboardingStep[]).forEach((n) => {
      stepsBar.append(el('div', {
        class: 'v2-step',
        'data-active': n === step ? 'true' : 'false',
        'data-done': n < step ? 'true' : 'false',
      },
      el('span', { class: 'v2-step-num', text: String(n) }),
      el('span', { text: STEP_TITLES[n] }),
      ));
    });

    const left = el('div');
    const valueOf = (key: string): string => {
      const input = left.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${key}"]`);
      return input?.value ?? '';
    };
    const bind = (node: HTMLInputElement | HTMLTextAreaElement, key: string): void => {
      node.addEventListener('input', () => store.patch({ [key]: node.value } as never));
    };
    const listField = (key: 'characters' | 'places' | 'plan', label: string, placeholder: string): void => {
      left.append(el('label', { class: 'v2-field-label', text: label }));
      const input = el('textarea', { class: 'v2-textarea', 'data-field': key, placeholder });
      input.value = draft[key].join('\n');
      bind(input, key);
      left.append(input);
      const chips = el('div', { class: 'v2-chip-list' });
      draft[key].forEach((item) => chips.append(el('span', { class: 'v2-chip', text: item })));
      left.append(chips);
    };

    if (step === 1) {
      left.append(el('label', { class: 'v2-field-label', text: '作品名' }));
      const name = el('input', { class: 'v2-input', 'data-field': 'workName', placeholder: '给这本书起个名字' });
      name.value = draft.workName; bind(name, 'workName'); left.append(name);
      left.append(el('label', { class: 'v2-field-label', text: '一句话世界' }));
      const world = el('textarea', { class: 'v2-textarea', 'data-field': 'worldLine', placeholder: '这里是个怎样的世界？' });
      world.value = draft.worldLine; bind(world, 'worldLine'); left.append(world);
      left.append(el('label', { class: 'v2-field-label', text: '感觉' }));
      const tone = el('input', { class: 'v2-input', 'data-field': 'tone', placeholder: '安静、克制、带一点悬疑…' });
      tone.value = draft.tone; bind(tone, 'tone'); left.append(tone);
    } else if (step === 2) {
      listField('characters', '人物（1–3 位，每行一个）', '守灯人 · 沉默，习惯把重要的事写进潮汐表');
    } else if (step === 3) {
      listField('places', '地点（点几下放地点，可跳过）', '灯塔下的旧渡口');
    } else if (step === 4) {
      listField('plan', '规划前几章（N1–N3，每行一个）', '雨夜抵达，发现钟声比昨天多响了一次');
    } else {
      left.append(el('h3', { text: '确认写入' }));
      left.append(el('p', { class: 'v2-lead', text: `${draft.workName || '未命名新书'} · 世界设定 1 条 · 人物 ${Math.max(1, draft.characters.length)} 位 · 地点 ${draft.places.length} 个 · 节点 N0–N3` }));
      left.append(el('p', { class: 'v2-lead', text: '写入将一次完成：世界设定 → 人物 → 地点 → 世界树节点与第 1 章。失败会整体回滚。' }));
    }

    const right = el('div');
    right.append(el('label', { class: 'v2-field-label', text: 'AI 帮你想（离线草稿 · 采纳后才填）' }));
    const suggestList = el('div', { class: 'v2-suggest-list' });
    templateSuggestions(step).forEach((text, index) => {
      const btn = el('button', { type: 'button', class: 'v2-suggest' },
        el('span', { class: 'v2-suggest-tag', text: '草稿' }), text);
      btn.addEventListener('click', () => {
        store.suggest(step, templateSuggestions(step));
        store.adopt(step, index);
        renderGuide();
      });
      suggestList.append(btn);
    });
    right.append(suggestList);

    const actions = el('div', { class: 'v2-modal-actions' });
    const skip = el('button', { type: 'button', class: 'v2-btn v2-btn-ghost', text: '跳过本步' });
    skip.addEventListener('click', () => { errorText = null; store.skipStep(step); renderGuide(); });
    actions.append(skip);
    if (step > 1) {
      const prev = el('button', { type: 'button', class: 'v2-btn', text: '上一步' });
      prev.addEventListener('click', () => { errorText = null; store.setStep((step - 1) as OnboardingStep); renderGuide(); });
      actions.append(prev);
    }
    if (step < 5) {
      const next = el('button', { type: 'button', class: 'v2-btn v2-btn-primary', text: '下一步' });
      next.addEventListener('click', () => {
        // 同步当前输入到草稿（textarea 的 input 已同步，这里兜底）
        if (step === 1) store.patch({ workName: valueOf('workName'), worldLine: valueOf('worldLine'), tone: valueOf('tone') });
        else if (step === 2) store.patch({ characters: splitLines(valueOf('characters')) });
        else if (step === 3) store.patch({ places: splitLines(valueOf('places')) });
        else if (step === 4) store.patch({ plan: splitLines(valueOf('plan')) });
        errorText = null;
        store.setStep((step + 1) as OnboardingStep);
        renderGuide();
      });
      actions.append(next);
    } else {
      const write = el('button', { type: 'button', class: 'v2-btn v2-btn-primary', id: 'v2OnboardWrite', text: '写入并开始' });
      write.addEventListener('click', () => {
        if (writing) return;
        writing = true;
        write.disabled = true;
        write.textContent = '写入中…';
        void Promise.resolve(options.onWrite(store.get())).then((res) => {
          writing = false;
          if (res.ok) {
            errorText = null;
            root.hidden = true;
            root.replaceChildren();
            document.body.removeAttribute('data-newbook');
            document.body.removeAttribute('data-onboarding');
            options.onStatus?.(null);
          } else {
            errorText = res.error || '写入失败，请重试';
            renderGuide();
          }
        });
      });
      actions.append(write);
      const back = el('button', { type: 'button', class: 'v2-btn', text: '回去改一改' });
      back.addEventListener('click', () => { errorText = null; store.setStep(4); renderGuide(); });
      actions.append(back);
    }
    const cancel = el('button', { type: 'button', class: 'v2-btn v2-btn-ghost', text: '关掉（下次可续）' });
    cancel.addEventListener('click', () => {
      // 关窗可续：保留草稿与上次步骤，只收起覆盖层
      mode = 'closed';
      root.hidden = true;
      root.replaceChildren();
      document.body.removeAttribute('data-newbook');
      document.body.removeAttribute('data-onboarding');
      options.onStatus?.(null);
      options.onCancel();
    });
    actions.append(cancel);

    const modal = el('div', { class: 'v2-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '起点引导' },
      el('h2', { text: `起点引导 · ${STEP_TITLES[step]}` }),
      stepsBar,
      el('div', { class: 'v2-guide-grid' }, left, right),
      actions,
    );
    if (errorText) modal.append(el('p', { class: 'v2-error', role: 'alert', text: `写入失败，已整体回滚：${errorText}。请重试。` }));
    root.replaceChildren(modal);
  }

  return {
    openNewBookChoice: renderChoice,
    openGuide: renderGuide,
    close,
    isOpen: () => mode !== 'closed',
    getMode: () => mode,
    store,
  };
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
