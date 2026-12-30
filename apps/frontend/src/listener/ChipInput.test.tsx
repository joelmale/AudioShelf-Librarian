/* @vitest-environment jsdom */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ChipInput, appendChipTerms } from './ChipInput.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;

afterEach(() => {
  if (root) act(() => root.unmount());
  document.body.replaceChildren();
});

function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function mountControlled(
  initial: string[],
  props?: Partial<React.ComponentProps<typeof ChipInput>>,
) {
  let latest = initial;
  function Harness() {
    const [values, setValues] = useState(initial);
    latest = values;
    return (
      <form onSubmit={(e) => e.preventDefault()}>
        <ChipInput
          name="genres"
          label="Favorite genres"
          values={values}
          onChange={setValues}
          {...props}
        />
      </form>
    );
  }
  const el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root.render(<Harness />));
  return {
    el,
    input: () => el.querySelector<HTMLInputElement>('input[name="genres"]')!,
    chips: () => Array.from(el.querySelectorAll('.ls-chip > span'), (s) => s.textContent),
    values: () => latest,
  };
}

describe('appendChipTerms', () => {
  it('trims, splits commas, deduplicates case-insensitively and enforces limits', () => {
    expect(appendChipTerms(['Mystery'], ' mystery, Sci-Fi , , Fantasy ')).toEqual({
      values: ['Mystery', 'Sci-Fi', 'Fantasy'],
      notice: '',
    });

    const tooLong = appendChipTerms([], 'a'.repeat(101), 30, 100);
    expect(tooLong.values).toEqual([]);
    expect(tooLong.notice).toContain('100 characters');

    const full = appendChipTerms(['One', 'Two'], 'Three, Four', 2, 100);
    expect(full.values).toEqual(['One', 'Two']);
    expect(full.notice).toContain('Up to 2 entries');
  });
});

describe('ChipInput', () => {
  it('keeps commas inside names when typing, pasting or selecting a suggestion', async () => {
    const view = await mountControlled([], { splitOnComma: false, suggestions: ['Bray, R.C.'] });
    const input = view.input();
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true,
    }));
    await act(async () => {
      input.focus();
      setNativeValue(input, 'Bray');
    });
    await act(async () => view.el.querySelector<HTMLButtonElement>('[role=option] button')!.click());
    expect(view.chips()).toEqual(['Bray, R.C.']);

    await act(async () => setNativeValue(input, 'Page, P.'));
    expect(input.value).toBe('Page, P.');
    await act(async () => { enter(); });
    expect(view.chips()).toEqual(['Bray, R.C.', 'Page, P.']);

    const pasted = 'Reader, A.';
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', { value: { getData: () => pasted } });
    await act(async () => {
      // jsdom does not insert clipboard text. Follow the browser's default
      // by applying the input change only if paste was not intercepted.
      if (input.dispatchEvent(pasteEvent)) setNativeValue(input, pasted);
    });
    expect(input.value).toBe(pasted);
    await act(async () => input.blur());
    expect(view.chips()).toEqual(['Bray, R.C.', 'Page, P.', pasted]);
  });

  it('creates chips on Enter, comma, paste and blur, and removes on button click or Backspace', async () => {
    const view = await mountControlled([]);
    const input = view.input();

    await act(async () => {
      input.focus();
      setNativeValue(input, 'Mystery');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(view.chips()).toEqual(['Mystery']);
    expect(input.value).toBe('');

    await act(async () => {
      setNativeValue(input, 'Sci-Fi,');
    });
    expect(view.chips()).toEqual(['Mystery', 'Sci-Fi']);
    expect(input.value).toBe('');

    await act(async () => {
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: { getData: () => 'Horror, mystery, Fantasy' },
      });
      input.dispatchEvent(pasteEvent);
    });
    expect(view.chips()).toEqual(['Mystery', 'Sci-Fi', 'Horror', 'Fantasy']);

    await act(async () => {
      setNativeValue(input, 'Noir');
      input.blur();
    });
    expect(view.chips()).toEqual(['Mystery', 'Sci-Fi', 'Horror', 'Fantasy', 'Noir']);

    await act(async () => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    });
    expect(view.chips()).toEqual(['Mystery', 'Sci-Fi', 'Horror', 'Fantasy']);

    await act(async () => {
      view.el.querySelector<HTMLButtonElement>('button[aria-label="Remove Sci-Fi"]')!.click();
    });
    expect(view.chips()).toEqual(['Mystery', 'Horror', 'Fantasy']);
  });

  it('shows autocomplete suggestions including canonical alias hints and supports keyboard and click selection', async () => {
    const view = await mountControlled([], {
      suggestions: ['Mystery', 'Space Opera'],
      libraryGenres: ['Mystery', 'Space Opera'],
      normalizeGenre: true,
    });
    const input = view.input();

    await act(async () => {
      input.focus();
      setNativeValue(input, 'scary');
    });

    const options = Array.from(view.el.querySelectorAll('[role="option"]'));
    expect(options.length).toBeGreaterThan(0);
    expect(options[0]!.textContent).toContain('Horror');
    expect(options[0]!.textContent).toContain('matches “scary”');

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(view.chips()).toEqual(['Horror']);

    await act(async () => {
      setNativeValue(input, 'spa');
    });
    const spaceOption = Array.from(view.el.querySelectorAll<HTMLButtonElement>('[role="option"] button'))
      .find((btn) => btn.textContent?.includes('Space Opera'))!;
    await act(async () => {
      spaceOption.click();
    });
    expect(view.chips()).toEqual(['Horror', 'Space Opera']);

    // Escape closes suggestions
    await act(async () => {
      setNativeValue(input, 'mys');
    });
    expect(view.el.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(view.el.querySelector('[role="listbox"]')).toBeNull();
  });

  it('renders normalization hints and replaces or deduplicates chips when accepted', async () => {
    const view = await mountControlled(['Sci-Fi', 'Scary', 'Horror'], {
      normalizeGenre: true,
      libraryGenres: ['Fantasy'],
    });

    expect(view.el.textContent).toContain('“Sci-Fi” matches Science Fiction');
    expect(view.el.textContent).toContain('“Scary” matches Horror');

    await act(async () => {
      Array.from(view.el.querySelectorAll<HTMLButtonElement>('.ls-chip-hint button'))
        .find((b) => b.textContent === 'Use Science Fiction')!
        .click();
    });
    expect(view.chips()).toEqual(['Science Fiction', 'Scary', 'Horror']);

    // Accepting Scary -> Horror deduplicates against existing Horror chip
    await act(async () => {
      Array.from(view.el.querySelectorAll<HTMLButtonElement>('.ls-chip-hint button'))
        .find((b) => b.textContent === 'Use Horror')!
        .click();
    });
    expect(view.chips()).toEqual(['Science Fiction', 'Horror']);
    expect(view.el.querySelector('.ls-chip-hints')).toBeNull();
  });
});
