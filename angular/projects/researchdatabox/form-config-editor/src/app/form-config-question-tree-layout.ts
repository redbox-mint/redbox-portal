import type { TreeEdge, TreeInspection, TreeQuestion } from './form-config-question-tree';

export const treeNodeWidth = 244;
export const treeNodeHeight = 126;
export type TreeOrientation = 'down' | 'right';
const margin = 20;

export function treeReachable(
  origin: number,
  edges: readonly TreeEdge[],
  direction: 'ancestors' | 'descendants'
): Set<number> {
  const [from, to] = direction === 'ancestors' ? (['target', 'source'] as const) : (['source', 'target'] as const);
  const visited = new Set([origin]);
  for (const node of visited) {
    for (const edge of edges) if (edge[from] === node) visited.add(edge[to]);
  }
  visited.delete(origin);
  return visited;
}

export function treeBranches(tree: TreeInspection) {
  const { questions, edges } = tree;
  const roots = questions.filter(question => !edges.some(edge => edge.target === question.index));
  if (roots.length > 1) {
    return roots.map(root => ({
      label: 'Q' + (root.index + 1) + ' ' + root.prompt,
      nodes: new Set([root.index, ...treeReachable(root.index, edges, 'descendants')]),
      edges,
    }));
  }

  for (const question of questions) {
    const outgoing = edges.filter(edge => edge.source === question.index);
    const choices = question.answers
      .map(answer => ({
        label: answer.label,
        matching: outgoing.filter(edge => edge.rule.a.includes(answer.value) && edge.rule.op !== 'notin'),
      }))
      .filter(choice => choice.matching.length);
    if (new Set(choices.map(choice => choice.matching.map(edge => edge.target).join(','))).size < 2) continue;
    return choices.map(({ label, matching }) => {
      const included = edges.filter(edge => edge.source !== question.index || matching.includes(edge));
      return {
        label,
        nodes: new Set([
          question.index,
          ...treeReachable(question.index, included, 'ancestors'),
          ...treeReachable(question.index, included, 'descendants'),
        ]),
        edges: included,
      };
    });
  }
  return [];
}

function rankingEdges(questions: readonly TreeQuestion[], edges: readonly TreeEdge[]): TreeEdge[] {
  const path = new Set<number>();
  const visited = new Set<number>();
  const rejected = new Set<TreeEdge>();
  const visit = (index: number): void => {
    if (visited.has(index)) return;
    path.add(index);
    for (const edge of edges.filter(item => item.source === index)) {
      if (path.has(edge.target)) rejected.add(edge);
      else visit(edge.target);
    }
    path.delete(index);
    visited.add(index);
  };
  for (const question of questions) visit(question.index);
  return edges.filter(edge => !rejected.has(edge));
}

export function layoutQuestionTree(
  questions: readonly TreeQuestion[],
  edges: readonly TreeEdge[],
  orientation: TreeOrientation
) {
  const layers: TreeQuestion[][] = [];
  const visible = new Set(questions.map(question => question.index));
  const connections = edges.filter(edge => visible.has(edge.source) && visible.has(edge.target));
  // Preserve the full diagram for inspection while excluding back edges from ranking.
  const forward = rankingEdges(questions, connections);
  const ranks = new Map<number, number>();
  const pending = new Map(
    questions.map(question => [question.index, forward.filter(edge => edge.target === question.index).length])
  );
  const leading = questions.filter(question => pending.get(question.index) === 0);
  for (let position = 0; position < leading.length; position++) {
    const question = leading[position];
    const rank = ranks.get(question.index) ?? 0;
    (layers[rank] ??= []).push(question);
    for (const edge of forward.filter(item => item.source === question.index)) {
      ranks.set(edge.target, Math.max(ranks.get(edge.target) ?? 0, rank + 1));
      const remaining = pending.get(edge.target)! - 1;
      pending.set(edge.target, remaining);
      if (!remaining) leading.push(questions.find(item => item.index === edge.target)!);
    }
  }
  const order = new Map<number, number>();
  for (const layer of layers) layer.forEach((question, index) => order.set(question.index, index));
  for (const backwards of [false, true, false]) {
    for (const layer of backwards ? [...layers].reverse() : layers) {
      const score = new Map(
        layer.map(question => {
          const neighbors = connections.flatMap(edge => {
            if (backwards && edge.source === question.index) return [order.get(edge.target)!];
            if (!backwards && edge.target === question.index) return [order.get(edge.source)!];
            return [];
          });
          return [
            question.index,
            neighbors.length
              ? neighbors.reduce((sum, position) => sum + position, 0) / neighbors.length
              : order.get(question.index)!,
          ];
        })
      );
      layer.sort((a, b) => score.get(a.index)! - score.get(b.index)! || a.index - b.index);
      layer.forEach((question, index) => order.set(question.index, index));
    }
  }

  const down = orientation === 'down';
  const across = down ? treeNodeWidth : treeNodeHeight;
  const along = down ? treeNodeHeight : treeNodeWidth;
  const acrossGap = down ? 32 : 30;
  const alongGap = down ? 80 : 112;
  const widest = Math.max(1, ...layers.map(layer => layer.length));
  const widthAcross = widest * (across + acrossGap) - acrossGap;
  const widthAlong = Math.max(1, layers.length) * (along + alongGap) - alongGap;
  const nodes = layers.flatMap((layer, row) =>
    layer.map((question, column) => {
      const cross = margin + ((widest - layer.length) * (across + acrossGap)) / 2 + column * (across + acrossGap);
      const main = margin + row * (along + alongGap);
      return { question, x: down ? cross : main, y: down ? main : cross };
    })
  );
  const points = new Map(nodes.map(node => [node.question.index, node]));
  const routes = connections.map((edge, index) => {
    const from = points.get(edge.source)!;
    const to = points.get(edge.target)!;
    if (!forward.includes(edge)) {
      // Curve back around the node boxes to keep cyclic references visible.
      const x1 = from.x + treeNodeWidth;
      const x2 = to.x + treeNodeWidth;
      const y1 = from.y + treeNodeHeight / 2;
      const y2 = to.y + treeNodeHeight / 2;
      const bend = Math.max(x1, x2) + alongGap / 2;
      const end = edge.source === edge.target ? y2 + treeNodeHeight / 4 : y2;
      return {
        edge,
        index,
        path: `M ${x1} ${y1} C ${bend} ${y1} ${bend} ${end} ${x2} ${end}`,
        x: bend,
        y: (y1 + end) / 2,
      };
    }
    const x1 = from.x + (down ? treeNodeWidth / 2 : treeNodeWidth);
    const x2 = to.x + (down ? treeNodeWidth / 2 : 0);
    const y1 = from.y + (down ? treeNodeHeight : treeNodeHeight / 2);
    const y2 = to.y + (down ? 0 : treeNodeHeight / 2);
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const controls = down ? `${x1} ${midY} ${x2} ${midY}` : `${midX} ${y1} ${midX} ${y2}`;
    const fanOut = connections.filter(candidate => candidate.source === edge.source).length > 2;
    // Put labels closer to their destinations where a fan of edges shares a source.
    const x = fanOut ? x1 + (x2 - x1) * (down ? 0.85 : 0.73) : midX;
    const y = fanOut ? y1 + (y2 - y1) * (down ? 0.73 : 0.85) : midY;
    return { edge, index, path: `M ${x1} ${y1} C ${controls} ${x2} ${y2}`, x, y };
  });
  const minWidth = (down ? widthAcross : widthAlong) + margin * 2;
  return {
    nodes,
    routes,
    width: Math.max(minWidth, ...routes.filter(route => !forward.includes(route.edge)).map(route => route.x + 75)),
    height: (down ? widthAlong : widthAcross) + margin * 2,
  };
}
