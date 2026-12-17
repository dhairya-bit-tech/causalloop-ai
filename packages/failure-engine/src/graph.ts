import type { CausalEdge, CausalNode } from "@causalloop/shared";

export class DirectedGraph {
  private readonly nodesMap = new Map<string, CausalNode>();
  private readonly adjacency = new Map<string, CausalEdge[]>();

  addNode(node: CausalNode): void {
    const existing = this.nodesMap.get(node.id);
    if (!existing) {
      this.nodesMap.set(node.id, node);
      this.adjacency.set(node.id, []);
    } else {
      this.nodesMap.set(node.id, {
        ...existing,
        failed: existing.failed || node.failed,
        durationMs: Math.max(existing.durationMs ?? 0, node.durationMs ?? 0) || existing.durationMs,
        provenance: existing.provenance === "observed" ? "observed" : node.provenance,
      });
    }
  }

  addEdge(edge: CausalEdge): void {
    const list = this.adjacency.get(edge.source) ?? [];
    if (!list.some((e) => e.id === edge.id)) {
      list.push(edge);
      this.adjacency.set(edge.source, list);
    }
  }

  getNodes(): CausalNode[] {
    return Array.from(this.nodesMap.values());
  }

  getEdges(): CausalEdge[] {
    const all: CausalEdge[] = [];
    for (const edges of this.adjacency.values()) {
      all.push(...edges);
    }
    return all;
  }

  getNeighbors(nodeId: string): CausalEdge[] {
    return this.adjacency.get(nodeId) ?? [];
  }

  /**
   * Traverses downstream dependencies from a starting node using BFS.
   */
  traverseDependencies(startNodeId: string): string[] {
    if (!this.nodesMap.has(startNodeId)) return [];
    const visited = new Set<string>();
    const queue: string[] = [startNodeId];
    const order: string[] = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      order.push(current);

      for (const edge of this.getNeighbors(current)) {
        if (!visited.has(edge.target)) {
          queue.push(edge.target);
        }
      }
    }
    return order;
  }

  /**
   * Detects directed cycles using 3-color DFS.
   */
  detectCycles(): string[][] {
    const state = new Map<string, "unvisited" | "visiting" | "visited">();
    for (const id of this.nodesMap.keys()) {
      state.set(id, "unvisited");
    }

    const stack: string[] = [];
    const cycles: string[][] = [];

    const dfs = (nodeId: string) => {
      state.set(nodeId, "visiting");
      stack.push(nodeId);

      for (const edge of this.getNeighbors(nodeId)) {
        const targetState = state.get(edge.target);
        if (targetState === "visiting") {
          const idx = stack.indexOf(edge.target);
          if (idx !== -1) {
            cycles.push([...stack.slice(idx), edge.target]);
          }
        } else if (targetState === "unvisited") {
          dfs(edge.target);
        }
      }

      stack.pop();
      state.set(nodeId, "visited");
    };

    for (const id of this.nodesMap.keys()) {
      if (state.get(id) === "unvisited") {
        dfs(id);
      }
    }
    return cycles;
  }

  /**
   * Computes the highest-weight path by node/edge duration in a DAG.
   * Falls back safely without infinite loops if cycles exist.
   */
  computeCriticalPath(): string[] {
    const cycles = this.detectCycles();
    if (cycles.length > 0) {
      return [];
    }

    const memo = new Map<string, { weight: number; path: string[] }>();

    const longestFrom = (nodeId: string): { weight: number; path: string[] } => {
      const cached = memo.get(nodeId);
      if (cached) return cached;

      const node = this.nodesMap.get(nodeId);
      const selfWeight = node?.durationMs ?? 1;
      const edges = this.getNeighbors(nodeId);

      if (edges.length === 0) {
        const leaf = { weight: selfWeight, path: [nodeId] };
        memo.set(nodeId, leaf);
        return leaf;
      }

      let bestSub = { weight: 0, path: [] as string[] };
      for (const edge of edges) {
        const sub = longestFrom(edge.target);
        const edgeWeight = edge.latencyMs ?? 0;
        if (sub.weight + edgeWeight > bestSub.weight) {
          bestSub = { weight: sub.weight + edgeWeight, path: sub.path };
        }
      }

      const result = {
        weight: selfWeight + bestSub.weight,
        path: [nodeId, ...bestSub.path],
      };
      memo.set(nodeId, result);
      return result;
    };

    let globalBest = { weight: -1, path: [] as string[] };
    for (const id of this.nodesMap.keys()) {
      const candidate = longestFrom(id);
      if (candidate.weight > globalBest.weight) {
        globalBest = candidate;
      }
    }
    return globalBest.path;
  }
}
