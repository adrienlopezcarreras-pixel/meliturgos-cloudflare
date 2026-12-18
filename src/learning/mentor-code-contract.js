import { parse } from 'acorn';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// Parse declarations rather than trusting model metadata, comments or strings.
// This is a conservative autonomous-edit contract, not a functional proof.
function contract(source) {
  let tree;
  try { tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }); }
  catch (error) {
    const line = String(source).split('\n')[(error?.loc?.line || 1) - 1] || '';
    throw Object.assign(new Error('MENTOR_CODE_SYNTAX_INVALID'), {
      code: 'MENTOR_CODE_SYNTAX_INVALID',
      syntax: `${String(error?.message || 'parse error')} — ligne: ${line.trim().slice(0, 140)}`,
    });
  }
  const names = new Set();
  const classes = new Map();
  function binding(node) {
    if (!node) return;
    if (node.type === 'Identifier') names.add(node.name);
    else if (node.type === 'ObjectPattern') node.properties.forEach(p => binding(p.value || p.argument));
    else if (node.type === 'ArrayPattern') node.elements.forEach(binding);
    else if (node.type === 'RestElement') binding(node.argument);
    else if (node.type === 'AssignmentPattern') binding(node.left);
  }
  for (const node of tree.body) {
    if (node.type === 'ExportDefaultDeclaration') names.add('default');
    if (node.type === 'ExportAllDeclaration') names.add(node.exported?.name || '*:' + node.source.value);
    if (node.type !== 'ExportNamedDeclaration') continue;
    for (const spec of node.specifiers || []) names.add(spec.exported.name || spec.exported.value);
    const decl = node.declaration;
    if (decl?.id) names.add(decl.id.name);
    for (const entry of decl?.declarations || []) binding(entry.id);
    if (decl?.type === 'ClassDeclaration') {
      classes.set(decl.id.name, new Set(decl.body.body
        .filter(item => !item.computed && item.key?.type !== 'PrivateIdentifier')
        .map(item => `${item.static ? 'static:' : ''}${item.kind || 'field'}:${item.key.name || item.key.value}`)));
    }
  }
  return { names, classes, tree };
}

// Compare parsed code, ignoring source positions and spelling differences
// between equivalent literals. Keep the actual RegExp, bigint and template
// data. Iteration avoids a second recursive walk of deep expressions.
function sameImplementation(before, after) {
  const stack = [[before, after]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (a === b || (a instanceof RegExp && b instanceof RegExp && String(a) === String(b))) continue;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false;
      if (key === 'start' || key === 'end' || (key === 'raw' && a.type === 'Literal')) continue;
      if (key === 'body' && Array.isArray(a[key]) && Array.isArray(b[key])) {
        const executable = item => item?.type !== 'EmptyStatement';
        stack.push([a[key].filter(executable), b[key].filter(executable)]);
      } else stack.push([a[key], b[key]]);
    }
  }
  return true;
}

// Only follow statement edges in this function. A return inside a callback,
// local class or nested declaration cannot satisfy the caller's contract.
// This guards against losing *all* value returns, not partial path errors.
function returnsValue(fn) {
  if (fn.body.type !== 'BlockStatement') return true; // concise arrow
  const stack = [fn.body];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    switch (node.type) {
      case 'ReturnStatement':
        if (node.argument) return true;
        break;
      case 'BlockStatement':
        for (const statement of node.body) stack.push(statement);
        break;
      case 'IfStatement':
        stack.push(node.consequent, node.alternate);
        break;
      case 'SwitchStatement':
        for (const branch of node.cases) for (const statement of branch.consequent) stack.push(statement);
        break;
      case 'TryStatement':
        stack.push(node.block, node.handler?.body, node.finalizer);
        break;
      case 'LabeledStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        stack.push(node.body);
    }
  }
  return false;
}

// Record only statically declared exports. The local editor may change
// bodies, rename parameters and append optional arguments. It cannot replace
// a callable by a value or silently change its calling convention.
function localInterfaces(tree) {
  const bindings = new Map(), shapes = new Map();
  for (const node of tree.body) {
    const decl = node.declaration || node;
    if (decl.id?.name) bindings.set(decl.id.name, decl);
    for (const item of decl.declarations || []) {
      if (item.id.type === 'Identifier') bindings.set(item.id.name, item.init);
    }
  }
  function record(key, node, member = false) {
    if (!node) return;
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) {
      const params = node.params.map(p => p.type === 'AssignmentPattern' ? '?' : p.type === 'RestElement' ? '*' : '!').join('');
      shapes.set(key, { member, params, returnsValue: returnsValue(node), kind: (node.async ? 'async' : 'sync') + (node.generator ? '*' : '') });
    } else if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      shapes.set(key, { member: true, params: '', kind: 'class' });
      for (const item of node.body.body) {
        if (!item.key || item.key.type === 'PrivateIdentifier' || (item.computed && item.key.type !== 'Literal')) continue;
        const entry = JSON.stringify([key, item.static, item.kind || 'field', item.key.name ?? String(item.key.value)]);
        record(entry, item.value, true);
      }
    }
  }
  for (const node of tree.body) {
    const decl = node.declaration;
    if (node.type === 'ExportDefaultDeclaration') record('default', decl.type === 'Identifier' ? bindings.get(decl.name) : decl);
    if (node.type !== 'ExportNamedDeclaration' || node.source) continue;
    if (decl?.id) record(decl.id.name, decl);
    for (const item of decl?.declarations || []) if (item.id.type === 'Identifier') record(item.id.name, item.init);
    for (const spec of node.specifiers) record(spec.exported.name ?? spec.exported.value, bindings.get(spec.local.name));
  }
  return shapes;
}

function assertLocalImplementation(before, after) {
  if (sameImplementation(before, after)) fail('MENTOR_IMPLEMENTATION_REQUIRED');
  const next = localInterfaces(after);
  for (const [key, prev] of localInterfaces(before)) {
    const current = next.get(key);
    if (current?.kind !== prev.kind || (prev.returnsValue && !current.returnsValue) ||
        !current.params.startsWith(prev.params) ||
        current.params.slice(prev.params.length).includes('!')) {
      fail(prev.member ? 'MENTOR_CLASS_CONTRACT_REMOVED' : 'MENTOR_EXPORT_CONTRACT_REMOVED');
    }
  }
}

export function assertMentorCodeContract(path, before, after, { localImplementation = false } = {}) {
  if (!/\.(?:js|mjs)$/.test(path)) return;
  const original = contract(before);
  const proposed = contract(after);
  if ([...original.names].some(name => !proposed.names.has(name))) fail('MENTOR_EXPORT_CONTRACT_REMOVED');
  for (const [name, methods] of original.classes) {
    if ([...methods].some(method => !proposed.classes.get(name)?.has(method))) fail('MENTOR_CLASS_CONTRACT_REMOVED');
  }
  if (localImplementation) assertLocalImplementation(original.tree, proposed.tree);
}
