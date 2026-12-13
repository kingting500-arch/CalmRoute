// Read the actual Taro view data. DevTools 2.01 cannot answer the 0.12.1 SDK's
// Page.getElement requests, but its documented evaluate API remains available.
export async function tree(app) {
  return app.evaluate(() => {
    const page = getCurrentPages().slice(-1)[0];
    const nodes = [];
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      nodes.push({ sid: node.sid, className: node.cl || '', text: node.v || '' });
      (node.cn || []).forEach(walk);
    };
    walk(page?.data?.root);
    return { route: page?.route, nodes };
  });
}
export async function waitFor(app, { className, text }, milliseconds = 35000) {
  const deadline = Date.now() + milliseconds;
  do {
    const current = await tree(app);
    const match = current.nodes.find(node => className ? node.className.split(' ').includes(className) : String(node.text).includes(text));
    if (match) return match;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error(`View not ready: ${className || text}; ${JSON.stringify(await tree(app))}`);
}
export async function tap(app, className) {
  const { sid } = await waitFor(app, { className });
  await app.evaluate(id => {
    const page = getCurrentPages().slice(-1)[0];
    const target = { id, dataset: { sid: id } };
    page.eh({ type: 'tap', target, currentTarget: target, detail: {}, timeStamp: Date.now(), touches: [], changedTouches: [] });
  }, sid);
}
