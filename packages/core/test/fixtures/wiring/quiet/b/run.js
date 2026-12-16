export function start(obj) {
  const steps = ['run', 'start', 'main'];
  return obj.get('main') + steps.join(',') + '/';
}
