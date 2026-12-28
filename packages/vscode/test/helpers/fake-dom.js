'use strict';
// A small DOM stand-in for the stage webview: enough for mountStages and the map
// canvas to build, style and handle events without a browser.
class FakeElement {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.attributes = {}; this.dataset = {}; this.listeners = {}; this.parentNode = null; this.className = ''; this.clientWidth = 900; this.clientHeight = 600; this.scrollTop = 0;
    const self = this; this.style = { cssText: '', setProperty() {}, set height(value) { self.styleHeight = value; }, get height() { return self.styleHeight; } };
    this.classList = { add: (...names) => { const set = new Set(this.className.split(' ').filter(Boolean)); names.forEach(name => set.add(name)); this.className = [...set].join(' '); }, remove: (...names) => { this.className = this.className.split(' ').filter(name => name && !names.includes(name)).join(' '); }, toggle: (name, on) => on ? this.classList.add(name) : this.classList.remove(name), contains: name => this.className.split(' ').includes(name) }; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = String(value); if (name === 'id' || name === 'value' || name === 'checked') this[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  append(...nodes) { for (const node of nodes) { if (node && typeof node === 'object') { node.parentNode?.children && (node.parentNode.children = node.parentNode.children.filter(child => child !== node)); node.parentNode = this; } this.children.push(node); } }
  replaceChild(node, old) { const index = this.children.indexOf(old); if (index < 0) return; node.parentNode?.children && (node.parentNode.children = node.parentNode.children.filter(child => child !== node)); node.parentNode = this; old.parentNode = null; this.children.splice(this.children.indexOf(old), 1, node); }
  insertBefore(node, ref) { const index = this.children.indexOf(ref); node.parentNode = this; this.children.splice(index < 0 ? this.children.length : index, 0, node); }
  replaceChildren(...nodes) { this.replaced = (this.replaced || 0) + 1; this.children = []; this.append(...nodes.map(node => node === undefined || node === null ? { text: String(node) } : node)); } // as a browser does: it writes the word
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  dispatch(type, event = {}) { for (const handler of this.listeners[type] || []) handler({ target: this, preventDefault() {}, ...event }); }
  closest(selector) { let node = this; while (node && node.matches) { if (node.matches(selector)) return node; node = node.parentNode; } return null; }
  matches(selector) { return selector.split(',').some(part => { part = part.trim(); const id = /^#([\w-]+)$/.exec(part); if (id) return (this.attributes.id ?? this.id) === id[1]; const role = /^\[role="(\w+)"\]$/.exec(part); if (role) return this.attributes.role === role[1]; const attr = /^\[data-([\w-]+)\]$/.exec(part); if (attr) return attr[1] in this.dataset; const cls = /^([a-z]*)((?:\.[\w-]+)+)$/.exec(part); if (cls) return (!cls[1] || this.tagName === cls[1].toUpperCase()) && cls[2].slice(1).split('.').every(name => this.classList.contains(name)); return this.tagName === part.toUpperCase(); }); }
  querySelectorAll(selector) { const out = []; const walk = node => { for (const child of node.children || []) if (child && typeof child === 'object') { if (child.matches && child.matches(selector)) out.push(child); walk(child); } }; walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight }; }
  setPointerCapture() {} focus() {} contains() { return true; }
}
function fakeDocument() {
  const doc = { createElement: tag => new FakeElement(tag, doc), createElementNS: (_ns, tag) => new FakeElement(tag, doc), createTextNode: text => ({ text: String(text) }), defaultView: { innerHeight: 800 } };
  return doc;
}
module.exports = { FakeElement, fakeDocument };
