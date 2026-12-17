const base = '';

export async function item(id: string) {
  return fetch(`${base}/api/items/${id}`).then(r => r.json());
}
export async function build() {
  return fetch('/api/build', { method: 'POST' });
}
export async function outside() {
  return fetch('https://api.example.com/api/items/1');
}
