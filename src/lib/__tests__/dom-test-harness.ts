/**
 * Lightweight, zero-dependency W3C-compatible DOM harness for executing real
 * React 18 (`createRoot` + `act`) component interaction tests in Node.
 * Note: This simulates DOM APIs in Node and is NOT a real Chromium/Playwright browser.
 */
import React from 'react';
import type { Root } from 'react-dom/client';

type ActFn = (callback: () => void | Promise<void>) => Promise<void>;

let cachedCreateRoot: ((container: HTMLElement) => Root) | null = null;
let cachedAct: ActFn | null = null;

export const act: ActFn = async (callback) => {
  if (!cachedAct) {
    const fromReact = (React as unknown as { act?: ActFn }).act;
    if (fromReact) {
      cachedAct = fromReact;
    } else {
      const testUtils = require('react-dom/test-utils') as { act: ActFn };
      cachedAct = testUtils.act;
    }
  }
  return cachedAct(callback);
};

type ListenerEntry = {
  fn: (event: FakeEvent) => void;
  capture: boolean;
};

export class FakeEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  key?: string;
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;
  defaultPrevented = false;
  cancelBubble = false;
  eventPhase = 0;

  constructor(
    type: string,
    init: { bubbles?: boolean; cancelable?: boolean; key?: string } = {}
  ) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = init.cancelable ?? true;
    this.key = init.key;
  }

  preventDefault(): void {
    if (this.cancelable) {
      this.defaultPrevented = true;
    }
  }

  stopPropagation(): void {
    this.cancelBubble = true;
  }

  stopImmediatePropagation(): void {
    this.cancelBubble = true;
  }
}

export class FakeNode {
  readonly nodeType: number;
  readonly nodeName: string;
  ownerDocument: FakeDocument | null = null;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.childNodes.forEach((child) => {
      child.parentNode = null;
    });
    this.childNodes = [];
    if (value !== '' && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(String(value)));
    }
  }

  contains(other: FakeNode | null): boolean {
    let cursor: FakeNode | null = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  appendChild<T extends FakeNode>(child: T): T {
    if (child.nodeType === 11) {
      const items = [...child.childNodes];
      items.forEach((item) => this.appendChild(item));
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (this.ownerDocument && !child.ownerDocument) {
      child.ownerDocument = this.ownerDocument;
    }
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends FakeNode>(newNode: T, refNode: FakeNode | null): T {
    if (!refNode) {
      return this.appendChild(newNode);
    }
    if (newNode.nodeType === 11) {
      const items = [...newNode.childNodes];
      items.forEach((item) => this.insertBefore(item, refNode));
      return newNode;
    }
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) {
      this.childNodes.push(newNode);
    } else {
      this.childNodes.splice(idx, 0, newNode);
    }
    return newNode;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  addEventListener(
    type: string,
    fn: (event: FakeEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    fn: (event: FakeEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => !(entry.fn === fn && entry.capture === capture))
    );
  }

  dispatchEvent(event: FakeEvent): boolean {
    if (!event.target) {
      event.target = this;
    }

    const path: FakeNode[] = [];
    let current: FakeNode | null = this;
    while (current) {
      path.push(current);
      current = current.parentNode;
    }

    // Capture phase (document -> target's parent)
    for (let i = path.length - 1; i >= 1; i -= 1) {
      if (event.cancelBubble) break;
      const node = path[i];
      event.eventPhase = 1;
      event.currentTarget = node;
      const list = [...(node.listeners.get(event.type) ?? [])];
      for (const entry of list) {
        if (entry.capture) entry.fn(event);
      }
    }

    // Target phase
    if (!event.cancelBubble) {
      event.eventPhase = 2;
      event.currentTarget = this;
      const list = [...(this.listeners.get(event.type) ?? [])];
      for (const entry of list) {
        entry.fn(event);
      }
    }

    // Bubble phase (target's parent -> document)
    if (event.bubbles) {
      for (let i = 1; i < path.length; i += 1) {
        if (event.cancelBubble) break;
        const node = path[i];
        event.eventPhase = 3;
        event.currentTarget = node;
        const list = [...(node.listeners.get(event.type) ?? [])];
        for (const entry of list) {
          if (!entry.capture) entry.fn(event);
        }
      }
    }

    return !event.defaultPrevented;
  }
}

export class FakeText extends FakeNode {
  data: string;

  constructor(text: string) {
    super(3, '#text');
    this.data = text;
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(value: string) {
    this.data = String(value);
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string) {
    this.data = String(value);
  }
}

export class FakeComment extends FakeNode {
  data: string;

  constructor(text: string) {
    super(8, '#comment');
    this.data = text;
  }

  override get textContent(): string {
    return '';
  }
}

export class FakeDocumentFragment extends FakeNode {
  constructor() {
    super(11, '#document-fragment');
  }
}

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  oninput: unknown = null;

  constructor(tagName: string) {
    const upper = tagName.toUpperCase();
    super(1, upper);
    this.tagName = upper;
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
  }

  get className(): string {
    return this.attributes.get('class') ?? '';
  }

  set className(val: string) {
    this.attributes.set('class', String(val));
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }

  set id(val: string) {
    this.attributes.set('id', String(val));
  }

  get disabled(): boolean {
    return this.attributes.has('disabled');
  }

  set disabled(val: boolean) {
    if (val) {
      this.attributes.set('disabled', '');
    } else {
      this.attributes.delete('disabled');
    }
  }

  get readOnly(): boolean {
    return this.attributes.has('readonly');
  }

  set readOnly(val: boolean) {
    if (val) {
      this.attributes.set('readonly', '');
    } else {
      this.attributes.delete('readonly');
    }
  }

  get type(): string {
    return this.attributes.get('type') ?? '';
  }

  set type(val: string) {
    this.attributes.set('type', String(val));
  }

  get href(): string {
    return this.attributes.get('href') ?? '';
  }

  set href(val: string) {
    this.attributes.set('href', String(val));
  }

  get rel(): string {
    return this.attributes.get('rel') ?? '';
  }

  set rel(val: string) {
    this.attributes.set('rel', String(val));
  }

  get download(): string {
    return this.attributes.get('download') ?? '';
  }

  set download(val: string) {
    this.attributes.set('download', String(val));
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    if (key === 'disabled' && (value === 'false' || value === null)) {
      this.attributes.delete(key);
      return;
    }
    if (key === 'oninput') {
      this.oninput = () => {};
    }
    this.attributes.set(key, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    if (this.disabled) {
      return;
    }
    const event = new FakeEvent('click', { bubbles: true, cancelable: true });
    this.dispatchEvent(event);
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const matches: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      if (node instanceof FakeElement && predicate(node)) {
        matches.push(node);
      }
      node.childNodes.forEach(walk);
    };
    this.childNodes.forEach(walk);
    return matches;
  }
}

export class FakeHTMLInputElement extends FakeElement {
  private _value = '';
  defaultValue = '';
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;

  constructor() {
    super('input');
  }

  get value(): string {
    return this._value;
  }

  set value(val: string) {
    this._value = String(val);
    this.selectionStart = this._value.length;
    this.selectionEnd = this._value.length;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

export class FakeHTMLIFrameElement extends FakeElement {
  constructor() {
    super('iframe');
  }
}

export class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  readonly head: FakeElement;
  activeElement: FakeElement | null = null;

  constructor() {
    super(9, '#document');
    this.ownerDocument = this;
    this.documentElement = new FakeElement('html');
    this.head = new FakeElement('head');
    this.body = new FakeElement('body');
    this.documentElement.ownerDocument = this;
    this.head.ownerDocument = this;
    this.body.ownerDocument = this;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tagName: string): FakeElement {
    const lower = tagName.toLowerCase();
    const el =
      lower === 'input' ? new FakeHTMLInputElement() : new FakeElement(lower);
    el.ownerDocument = this;
    return el;
  }

  createElementNS(ns: string, qualifiedName: string): FakeElement {
    const el = new FakeElement(qualifiedName);
    el.namespaceURI = ns;
    el.ownerDocument = this;
    return el;
  }

  createTextNode(text: string): FakeText {
    const node = new FakeText(text);
    node.ownerDocument = this;
    return node;
  }

  createComment(text: string): FakeComment {
    const node = new FakeComment(text);
    node.ownerDocument = this;
    return node;
  }

  createDocumentFragment(): FakeDocumentFragment {
    const frag = new FakeDocumentFragment();
    frag.ownerDocument = this;
    return frag;
  }
}

export interface MountedHarness {
  doc: FakeDocument;
  container: FakeElement;
  root: Root;
  rerender: (element: React.ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
  getInput: () => FakeHTMLInputElement;
  getButtons: () => FakeElement[];
  findButton: (labelPattern: RegExp) => FakeElement | undefined;
  findByRole: (role: string) => FakeElement[];
  typeInInput: (input: FakeHTMLInputElement, nextValue: string) => Promise<void>;
  pressKey: (target: FakeElement, key: string) => Promise<void>;
  clickButton: (btn: FakeElement) => Promise<void>;
  submitForm: () => Promise<void>;
}

export async function mountComponent(
  element: React.ReactElement
): Promise<MountedHarness> {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevElement = g.Element;
  const prevHTMLElement = g.HTMLElement;
  const prevHTMLInputElement = g.HTMLInputElement;
  const prevHTMLIFrameElement = g.HTMLIFrameElement;
  const prevNode = g.Node;
  const prevNavigator = g.navigator;
  const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

  const doc = new FakeDocument();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.document = doc;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLInputElement = FakeHTMLInputElement;
  g.HTMLIFrameElement = FakeHTMLIFrameElement;
  g.Node = FakeNode;
  const fakeNavigator = { userAgent: 'Mozilla/5.0 (Node Test Harness)' };
  g.navigator = fakeNavigator;
  g.window = {
    document: doc,
    location: { origin: 'https://unisave.local' },
    navigator: fakeNavigator,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
  };

  const cleanupGlobals = () => {
    g.window = prevWindow;
    g.document = prevDocument;
    g.Element = prevElement;
    g.HTMLElement = prevHTMLElement;
    g.HTMLInputElement = prevHTMLInputElement;
    g.HTMLIFrameElement = prevHTMLIFrameElement;
    g.Node = prevNode;
    g.navigator = prevNavigator;
    g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  };

  let root!: Root;
  try {
    if (!cachedCreateRoot) {
      const reactDomClient = require('react-dom/client') as typeof import('react-dom/client');
      cachedCreateRoot = reactDomClient.createRoot;
    }
    const createRootFn = cachedCreateRoot;
    await act(async () => {
      root = createRootFn(container as unknown as HTMLElement);
      root.render(element);
    });
  } catch (err) {
    cleanupGlobals();
    throw err;
  }

  return {
    doc,
    container,
    root,
    async rerender(nextElement: React.ReactElement) {
      await act(async () => {
        root.render(nextElement);
      });
    },
    async unmount() {
      try {
        await act(async () => {
          root.unmount();
        });
      } finally {
        cleanupGlobals();
      }
    },
    getInput() {
      const inputs = container.findAll((el) => el instanceof FakeHTMLInputElement);
      if (inputs.length === 0) {
        throw new Error('No input element found in mounted component.');
      }
      return inputs[0] as FakeHTMLInputElement;
    },
    getButtons() {
      return container.findAll((el) => el.tagName === 'BUTTON');
    },
    findButton(labelPattern: RegExp) {
      return container
        .findAll((el) => el.tagName === 'BUTTON')
        .find(
          (btn) =>
            labelPattern.test(btn.textContent) ||
            labelPattern.test(btn.getAttribute('aria-label') ?? '')
        );
    },
    findByRole(role: string) {
      return container.findAll((el) => el.getAttribute('role') === role);
    },
    async typeInInput(input: FakeHTMLInputElement, nextValue: string) {
      await act(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(
          FakeHTMLInputElement.prototype,
          'value'
        );
        descriptor?.set?.call(input, nextValue);
        input.dispatchEvent(new FakeEvent('input', { bubbles: true }));
      });
    },
    async pressKey(target: FakeElement, key: string) {
      await act(async () => {
        target.dispatchEvent(new FakeEvent('keydown', { bubbles: true, key }));
      });
    },
    async clickButton(btn: FakeElement) {
      await act(async () => {
        if (btn.disabled) {
          return;
        }
        btn.click();
        const buttonType = btn.getAttribute('type') ?? '';
        if (buttonType === 'submit') {
          let cursor: FakeNode | null = btn.parentNode;
          while (cursor) {
            if (cursor instanceof FakeElement && cursor.tagName === 'FORM') {
              cursor.dispatchEvent(new FakeEvent('submit', { bubbles: true }));
              break;
            }
            cursor = cursor.parentNode;
          }
        }
      });
    },
    async submitForm() {
      const forms = container.findAll((el) => el.tagName === 'FORM');
      if (forms.length === 0) {
        throw new Error('No form element found in mounted component.');
      }
      await act(async () => {
        forms[0].dispatchEvent(new FakeEvent('submit', { bubbles: true }));
      });
    },
  };
}
