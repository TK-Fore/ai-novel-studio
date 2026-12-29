// @vitest-environment jsdom
/**
 * spike：@xyflow/react 13 + @dagrejs/dagre 3 在 React 19 / jsdom 下的最小只读树。
 *
 * 实测结论（2026-12-29）：
 *  - react 19.3.1 与 xyflow 13.1.0（peer react>=18）**能跑**，无 peer 冲突、无运行时报错；
 *  - dagre 3.1.5 纯 JS 布局：LR 方向输出单调递增 x，可把「坐标计算」与「渲染」彻底分开；
 *  - jsdom 缺 ResizeObserver → xyflow useResizeHandler 直接 ReferenceError；测试需 stub（见下）；
 *  - 边要渲染必须：① 节点组件里放 <Handle>（source→target），② 给节点 width/height，
 *    否则 getEdgePosition 的 handleBounds 为空、边静默不画（不是报错，是「看着像没连线」）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import dagre from '@dagrejs/dagre';
import { Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe(el: Element) {
    const entry = {
      target: el,
      contentRect: { width: 800, height: 400, top: 0, left: 0, right: 800, bottom: 400, x: 0, y: 0 },
      borderBoxSize: [{ inlineSize: 800, blockSize: 400 }],
      contentBoxSize: [{ inlineSize: 800, blockSize: 400 }],
      devicePixelContentBoxSize: [{ inlineSize: 800, blockSize: 400 }],
    } as unknown as ResizeObserverEntry;
    this.cb([entry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
  constructor(private cb: ResizeObserverCallback) {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

/** 自定义节点：只读、左右各一个 Handle（左=target、右=source，左到右树）。 */
function TreeNode({ data }: NodeProps) {
  const d = data as { label: string };
  return (
    <div data-testid="tnode">
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <span>{d.label}</span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}
const NODE_TYPES = { tnode: TreeNode };

function layoutTree(): Node[] {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 12, ranksep: 48 });
  g.setDefaultEdgeLabel(() => ({}));
  const nodes = [
    { id: 'n0', w: 150, h: 56 },
    { id: 'n1', w: 150, h: 56 },
    { id: 'n2', w: 150, h: 56 },
  ];
  nodes.forEach((n) => g.setNode(n.id, { width: n.w, height: n.h }));
  g.setEdge('n0', 'n1');
  g.setEdge('n1', 'n2');
  dagre.layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id);
    return {
      id: n.id,
      type: 'tnode',
      position: { x: p.x - n.w / 2, y: p.y - n.h / 2 },
      width: n.w,
      height: n.h,
      data: { label: n.id },
      // 数据驱动句柄：jsdom 量不到 offsetWidth/offsetHeight → ResizeObserver 回调里 dimensions=0，
      // handleBounds 永远为空（边静默不画）。显式给 handles 后 parseHandles 直接算，不依赖 DOM 测量。
      handles: [
        { id: 'in', type: 'target', position: Position.Left, x: 0, y: n.h / 2 - 6, width: 12, height: 12 },
        { id: 'out', type: 'source', position: Position.Right, x: n.w - 12, y: n.h / 2 - 6, width: 12, height: 12 },
      ],
    };
  });
}

describe('spike · xyflow + dagre 只读树', () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      const r = root;
      act(() => r.unmount());
      root = null;
    }
    document.body.innerHTML = '';
  });

  it('dagre 输出单调递增的 x 坐标（左到右）', () => {
    const nodes = layoutTree();
    expect(nodes[0]!.position.x).toBeLessThan(nodes[1]!.position.x);
    expect(nodes[1]!.position.x).toBeLessThan(nodes[2]!.position.x);
  });

  it('ReactFlow 只读挂载：渲染 3 节点 2 边，且不可拖/不可连', async () => {
    const nodes = layoutTree();
    const edges: Edge[] = [
      { id: 'e01', source: 'n0', target: 'n1' },
      { id: 'e12', source: 'n1', target: 'n2' },
    ];
    const host = document.createElement('div');
    host.style.width = '800px';
    host.style.height = '400px';
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          fitView={false}
        />,
      );
    });

    expect(host.querySelectorAll('.react-flow__node').length).toBe(3);
    expect(host.querySelectorAll('.react-flow__edge').length).toBe(2);
    expect(host.querySelectorAll('[data-testid="tnode"]').length).toBe(3);
    // 只读：没有任何可拖拽属性/连线路由句柄
    expect(host.querySelectorAll('.react-flow__handle.connectable').length).toBe(0);
  });
});
