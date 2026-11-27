import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  ArrowDownUp,
  ArrowLeftRight,
  Ban,
  Check,
  ChevronDown,
  Columns3,
  Crosshair,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Layers,
  List,
  Maximize2,
  Minus,
  MousePointer,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ActiveViewportMarker,
  BranchColorScope,
  Conversation,
  TreeLayoutStyle,
  TreeOrientation,
  TreePositionMarkerStyle,
} from '../types/chat';
import { computeTreeLayout, type PositionedNode } from '../utils/treeLayout';
import {
  deriveBranchLabel,
  findBranchRootForNode,
  getBranchStats,
  isBranchEntryNode,
} from '../utils/treeOps';
import {
  buildBranchOutline,
  computeEntryPointsLayout,
  type PositionedEntryNode,
} from '../utils/branchOutline';
import {
  CLEAR_COLOR_SENTINEL,
  darkenHex,
  hexToRgba,
  resolveNodeBranchColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import {
  buildMergedBranchContext,
  countVisibleSelectedTiles,
  formatTokenCount,
  getNodeTokenCount,
  getRangeFromNearestSelectedAncestor,
  getTileProvenance,
  type MergeBranchOptions,
} from '../utils/mergeContext';
import {
  expandIdsWithHiddenUser,
  findIntersectingBoxes,
  getEntryBranchRange,
  getHierarchicalSelectionRange,
  screenRectToWorldRect,
  toggleSingleTileSelection,
} from '../utils/treeSelection';
import { NodeColorTitlePopover } from './NodeColorTitlePopover';
import { MergeBranchPopover } from './MergeBranchPopover';
import { GraphNavigationBubble } from './GraphNavigationBubble';

interface BranchGraph2DProps {
  conversation: Conversation;
  selectedNodeId: string | null;
  branchParentId: string | null;
  viewportMarkers?: ActiveViewportMarker[];
  colorPrefs?: BranchColorPrefs;
  graphBgColor?: string | null;
  isStreaming?: boolean;
  onSelectNode: (nodeId: string, searchQuery?: string) => void;
  onOpenNodeAsWindow?: (nodeId: string) => void;
  onCloseNodeWindow?: (nodeId: string) => void;
  onStartBranchFrom: (nodeId: string) => void;
  onSetBranchColor?: (
    nodeId: string,
    color: string | undefined,
    scope: BranchColorScope,
    persistAsDefault?: boolean,
    pairedHiddenUserId?: string
  ) => void;
  onSetMultiBranchColor?: (
    nodeIds: string[],
    color: string | null,
    persistAsDefault?: boolean
  ) => void;
  onChangeDefaultColorScope?: (scope: BranchColorScope, nodeId?: string) => void;
  onDeleteSavedColor?: (color: string) => void;
  onRenameBranch?: (nodeId: string, label: string) => void;
  onCreateMergedBranch?: (
    selectedTileIds: string[],
    prompt: string,
    options?: MergeBranchOptions
  ) => void;
  onDeleteSubtree?: (nodeId: string) => void;
}

const MIN_SCALE = 0.35;
const MAX_SCALE = 1.65;
const SHOW_USER_TILES_KEY = 'folio_graph_show_user_tiles_v1';

function isDarkHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}

export function BranchGraph2D({
  conversation,
  selectedNodeId,
  branchParentId,
  viewportMarkers = [],
  colorPrefs,
  graphBgColor = null,
  isStreaming = false,
  onSelectNode,
  onOpenNodeAsWindow,
  onCloseNodeWindow,
  onStartBranchFrom,
  onSetBranchColor,
  onSetMultiBranchColor,
  onChangeDefaultColorScope,
  onDeleteSavedColor,
  onRenameBranch,
  onCreateMergedBranch,
  onDeleteSubtree,
}: BranchGraph2DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);
  const [orientation, setOrientation] = useState<TreeOrientation>('vertical');
  const [graphMode, setGraphMode] = useState<'detail' | 'entries'>('detail');
  const [layoutStyle, setLayoutStyle] = useState<TreeLayoutStyle>(() => {
    try {
      const saved = window.localStorage.getItem('folio_tree_layout_style_v1');
      if (saved === 'spine' || saved === 'symmetric' || saved === 'column') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'spine';
  });
  const [positionMarkerStyle, setPositionMarkerStyle] = useState<TreePositionMarkerStyle>(() => {
    try {
      const saved = window.localStorage.getItem('folio_tree_position_style_v1');
      if (saved === 'badges' || saved === 'radar') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'badges';
  });
  const [isLayoutMenuOpen, setIsLayoutMenuOpen] = useState(false);
  const [revealedToolbarId, setRevealedToolbarId] = useState<string | null>(null);
  const toolbarRevealTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toolbarRevealTimerRef.current !== null) {
        window.clearTimeout(toolbarRevealTimerRef.current);
      }
    };
  }, []);

  const startToolbarReveal = useCallback((id: string) => {
    if (toolbarRevealTimerRef.current !== null) {
      window.clearTimeout(toolbarRevealTimerRef.current);
    }
    toolbarRevealTimerRef.current = window.setTimeout(() => {
      setRevealedToolbarId(id);
    }, 7000);
  }, []);

  const cancelToolbarReveal = useCallback(() => {
    if (toolbarRevealTimerRef.current !== null) {
      window.clearTimeout(toolbarRevealTimerRef.current);
      toolbarRevealTimerRef.current = null;
    }
    setRevealedToolbarId(null);
  }, []);
  const [showUserTiles, setShowUserTiles] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SHOW_USER_TILES_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [transform, setTransform] = useState({ x: 40, y: 32, scale: 0.9 });
  const [isPanning, setIsPanning] = useState(false);
  const [isCtrlPressed, setIsCtrlPressed] = useState(false);
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [popoverState, setPopoverState] = useState<{
    nodeId: string;
    anchor: { x: number; y: number };
    multiNodeIds?: string[];
    selectedVisibleCount?: number;
  } | null>(null);
  const [selectedTileIds, setSelectedTileIds] = useState<string[]>([]);
  const [lastAltAnchorId, setLastAltAnchorId] = useState<string | null>(null);
  const [isDarkDoc, setIsDarkDoc] = useState<boolean>(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const sync = () => setIsDarkDoc(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const [isProvenanceMode, setIsProvenanceMode] = useState(false);
  const [hoveredProvenanceNodeId, setHoveredProvenanceNodeId] = useState<string | null>(null);
  const [isMergePanelOpen, setIsMergePanelOpen] = useState(false);
  const panOriginRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    tx: number;
    ty: number;
    button: number;
    maxDist: number;
  } | null>(null);
  const suppressNextContextMenuRef = useRef(false);
  const marqueeRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    active: boolean;
    additive: boolean;
    initialSelectedIds: string[];
  } | null>(null);
  const lastAutoFitKeyRef = useRef<string>('');

  // Close tile popover and clear multi-selection when switching conversations
  useEffect(() => {
    setPopoverState(null);
    setSelectedTileIds([]);
    setLastAltAnchorId(null);
    setHoveredProvenanceNodeId(null);
    setIsMergePanelOpen(false);
    setMarqueeRect(null);
    marqueeRef.current = null;
  }, [conversation.id]);

  // Prune deleted node IDs from active multi-selection and alt-anchor
  useEffect(() => {
    setSelectedTileIds((prev) => {
      if (prev.length === 0) return prev;
      const filtered = prev.filter((id) => Boolean(conversation.nodes[id]));
      return filtered.length === prev.length ? prev : filtered;
    });
    setLastAltAnchorId((prev) => (prev && !conversation.nodes[prev] ? null : prev));
  }, [conversation.nodes]);

  // Track Ctrl/Cmd key for visual crosshair cursor feedback during marquee selection
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        setIsCtrlPressed(true);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        setIsCtrlPressed(e.ctrlKey || e.metaKey);
      }
    };

    const handleBlur = () => {
      setIsCtrlPressed(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  // Press Escape to clear active tile selection (when no popover/menu is open)
  useEffect(() => {
    if (selectedTileIds.length === 0 && !marqueeRect) return;
    if (popoverState || isMergePanelOpen || isLayoutMenuOpen) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setSelectedTileIds([]);
      setLastAltAnchorId(null);
      setMarqueeRect(null);
      marqueeRef.current = null;
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [selectedTileIds.length, marqueeRect, popoverState, isMergePanelOpen, isLayoutMenuOpen]);

  const selectedTileSet = useMemo(() => new Set(selectedTileIds), [selectedTileIds]);

  const activeProvenance = useMemo(() => {
    if (!isProvenanceMode || !hoveredProvenanceNodeId) return null;
    return getTileProvenance(conversation, hoveredProvenanceNodeId);
  }, [conversation, isProvenanceMode, hoveredProvenanceNodeId]);

  const visibleSelectedCount = useMemo(
    () => countVisibleSelectedTiles(conversation, selectedTileIds, showUserTiles),
    [conversation, selectedTileIds, showUserTiles]
  );

  // Close merge popover if all selected tiles were deleted or cleared
  useEffect(() => {
    if (visibleSelectedCount === 0) {
      setIsMergePanelOpen(false);
    }
  }, [visibleSelectedCount]);

  const mergePreview = useMemo(() => {
    if (visibleSelectedCount === 0) return null;
    return buildMergedBranchContext(conversation, selectedTileIds, '', {
      showUserTiles,
    });
  }, [conversation, selectedTileIds, showUserTiles, visibleSelectedCount]);

  const handleToggleShowUserTiles = useCallback((nextShow: boolean) => {
    setShowUserTiles(nextShow);
    try {
      window.localStorage.setItem(SHOW_USER_TILES_KEY, String(nextShow));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleSelectLayoutStyle = useCallback((nextStyle: TreeLayoutStyle) => {
    setLayoutStyle(nextStyle);
    setIsLayoutMenuOpen(false);
    try {
      window.localStorage.setItem('folio_tree_layout_style_v1', nextStyle);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleSelectPositionMarkerStyle = useCallback((nextStyle: TreePositionMarkerStyle) => {
    setPositionMarkerStyle(nextStyle);
    try {
      window.localStorage.setItem('folio_tree_position_style_v1', nextStyle);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (!isLayoutMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (layoutMenuRef.current && !layoutMenuRef.current.contains(e.target as Node)) {
        setIsLayoutMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsLayoutMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isLayoutMenuOpen]);

  const layout = useMemo(
    () =>
      computeTreeLayout(conversation, orientation, {
        hideUserNodes: !showUserTiles,
        layoutStyle,
      }),
    [conversation, orientation, showUserTiles, layoutStyle]
  );

  const branchOutline = useMemo(() => buildBranchOutline(conversation), [conversation]);
  const activeBranchRootId = useMemo(
    () => findBranchRootForNode(conversation, selectedNodeId ?? conversation.activeNodeId),
    [conversation, selectedNodeId]
  );
  const entryLayout = useMemo(
    () => computeEntryPointsLayout(branchOutline, orientation, activeBranchRootId),
    [branchOutline, orientation, activeBranchRootId]
  );

  const branchRangeEntries = useMemo(
    () =>
      branchOutline.map((entry) => ({
        rootNodeId: entry.rootNodeId,
        parentBranchRootId: entry.parentBranchRootId,
        threadNodeIds: entry.threadNodes.map((n) => n.id),
      })),
    [branchOutline]
  );

  const handleAltSelectTile = useCallback(
    (targetNodeId: string, useRange: boolean) => {
      setPopoverState(null);

      // Strg+Alt+Click: select hierarchical range from anchor (or nearest selected ancestor)
      if (useRange) {
        let rangeIds: string[] | null = null;
        if (
          lastAltAnchorId &&
          lastAltAnchorId !== targetNodeId &&
          conversation.nodes[lastAltAnchorId]
        ) {
          rangeIds = getHierarchicalSelectionRange(
            conversation.nodes,
            lastAltAnchorId,
            targetNodeId
          );
        } else if (selectedTileSet.size > 0) {
          rangeIds = getRangeFromNearestSelectedAncestor(
            conversation,
            targetNodeId,
            selectedTileSet
          );
        }

        if (rangeIds && rangeIds.length > 0) {
          const fullRange = expandIdsWithHiddenUser(rangeIds, conversation.nodes, showUserTiles);
          setSelectedTileIds((prev) => Array.from(new Set([...prev, ...fullRange])));
          setLastAltAnchorId(targetNodeId);
          return;
        }
      }

      // Plain Alt+Click ALWAYS toggles ONLY this exact individual tile!
      const { nextIds, added } = toggleSingleTileSelection(
        selectedTileIds,
        targetNodeId,
        conversation.nodes,
        showUserTiles
      );
      setSelectedTileIds(nextIds);
      setLastAltAnchorId(added ? targetNodeId : null);
    },
    [conversation, lastAltAnchorId, selectedTileIds, selectedTileSet, showUserTiles]
  );

  const handleAltSelectBranchEntry = useCallback(
    (entryRootId: string, threadNodeIds: string[], useRange: boolean) => {
      setPopoverState(null);

      if (useRange) {
        const anchorRootId = lastAltAnchorId
          ? branchRangeEntries.some((entry) => entry.rootNodeId === lastAltAnchorId)
            ? lastAltAnchorId
            : findBranchRootForNode(conversation, lastAltAnchorId)
          : null;

        if (anchorRootId && anchorRootId !== entryRootId) {
          const rangeIds = getEntryBranchRange(branchRangeEntries, anchorRootId, entryRootId);
          if (rangeIds.length > 0) {
            setSelectedTileIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
            setLastAltAnchorId(entryRootId);
            return;
          }
        }
      }

      const allAlreadySelected =
        threadNodeIds.length > 0 && threadNodeIds.every((id) => selectedTileSet.has(id));
      if (allAlreadySelected) {
        const removeSet = new Set(threadNodeIds);
        setSelectedTileIds(selectedTileIds.filter((id) => !removeSet.has(id)));
        setLastAltAnchorId(null);
      } else {
        setSelectedTileIds(Array.from(new Set([...selectedTileIds, ...threadNodeIds])));
        setLastAltAnchorId(entryRootId);
      }
    },
    [branchRangeEntries, conversation, lastAltAnchorId, selectedTileIds, selectedTileSet]
  );

  const computeMarqueeMatchedIds = useCallback(
    (worldRect: { minX: number; minY: number; maxX: number; maxY: number }): string[] => {
      if (graphMode === 'entries') {
        const hits = findIntersectingBoxes(worldRect, entryLayout.nodes);
        const ids = new Set<string>();
        for (const hit of hits) {
          for (const n of hit.entry.threadNodes) {
            ids.add(n.id);
          }
        }
        return Array.from(ids);
      }

      const hits = findIntersectingBoxes(worldRect, layout.nodes);
      const rawIds = hits.map((hit) => hit.node.id);
      return expandIdsWithHiddenUser(rawIds, conversation.nodes, showUserTiles);
    },
    [conversation.nodes, entryLayout.nodes, graphMode, layout.nodes, showUserTiles]
  );

  // Map live viewport markers to visible Detail tiles (gracefully mapping hidden user nodes to their visible model reply)
  const detailMarkersByNodeId = useMemo(() => {
    const map = new Map<string, ActiveViewportMarker[]>();
    if (viewportMarkers.length === 0) return map;
    const visibleIds = new Set(layout.nodes.map((n) => n.node.id));
    for (const marker of viewportMarkers) {
      let targetId = marker.nodeId;
      if (!visibleIds.has(targetId) && !showUserTiles) {
        const raw = conversation.nodes[targetId];
        if (raw?.role === 'user') {
          const modelChild = Object.values(conversation.nodes).find(
            (n) => n.parentId === targetId && visibleIds.has(n.id)
          );
          if (modelChild) targetId = modelChild.id;
        }
      }
      if (!visibleIds.has(targetId)) continue;
      const list = map.get(targetId) ?? [];
      list.push(marker);
      map.set(targetId, list);
    }
    return map;
  }, [conversation.nodes, layout.nodes, showUserTiles, viewportMarkers]);

  // Map live viewport markers to Entry-Point cards (by branch root)
  const entryMarkersByRootId = useMemo(() => {
    const map = new Map<string, ActiveViewportMarker[]>();
    if (viewportMarkers.length === 0) return map;
    for (const marker of viewportMarkers) {
      const rootId = findBranchRootForNode(conversation, marker.nodeId);
      if (!rootId) continue;
      const list = map.get(rootId) ?? [];
      if (!list.some((m) => m.windowId === marker.windowId)) {
        list.push(marker);
        map.set(rootId, list);
      }
    }
    return map;
  }, [conversation, viewportMarkers]);

  const activeBounds = graphMode === 'entries' ? entryLayout.bounds : layout.bounds;
  const hasAnyNodes =
    graphMode === 'entries' ? entryLayout.nodes.length > 0 : layout.nodes.length > 0;

  const stats = useMemo(() => getBranchStats(conversation), [conversation]);

  const fitToView = useCallback(() => {
    const el = containerRef.current;
    if (!el || !hasAnyNodes) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const contentWidth = Math.max(activeBounds.width, 280);
    const contentHeight = Math.max(activeBounds.height, 220);

    const scaleX = (rect.width - 56) / contentWidth;
    const scaleY = (rect.height - 108) / contentHeight;
    const rawFit = Math.min(scaleX, scaleY);
    const nextScale = Math.max(MIN_SCALE, Math.min(1.05, rawFit));

    const centerX = (activeBounds.minX + activeBounds.maxX) / 2;
    const centerY = (activeBounds.minY + activeBounds.maxY) / 2;

    setTransform({
      x: rect.width / 2 - centerX * nextScale,
      y: Math.max(54, rect.height / 2 - centerY * nextScale),
      scale: nextScale,
    });
  }, [activeBounds, hasAnyNodes]);

  const focusNodeOnCanvas = useCallback(
    (targetNodeId: string) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const nextScale = Math.max(0.88, Math.min(1.05, transform.scale));

      if (graphMode === 'entries') {
        const rootId = findBranchRootForNode(conversation, targetNodeId) ?? targetNodeId;
        const target = entryLayout.nodes.find((n) => n.entry.rootNodeId === rootId);
        if (!target) return;
        setTransform({
          x: rect.width / 2 - (target.x + target.width / 2) * nextScale,
          y: rect.height / 2 - (target.y + target.height / 2) * nextScale,
          scale: nextScale,
        });
        return;
      }

      let target = layout.nodes.find((n) => n.node.id === targetNodeId);
      if (!target && !showUserTiles) {
        const raw = conversation.nodes[targetNodeId];
        if (raw?.role === 'user') {
          target = layout.nodes.find((n) => n.node.parentId === targetNodeId);
        }
      }
      if (!target) return;
      setTransform({
        x: rect.width / 2 - (target.x + target.width / 2) * nextScale,
        y: rect.height / 2 - (target.y + target.height / 2) * nextScale,
        scale: nextScale,
      });
    },
    [conversation, entryLayout.nodes, graphMode, layout.nodes, showUserTiles, transform.scale]
  );

  const focusActiveNode = useCallback(() => {
    const targetId = selectedNodeId ?? conversation.activeNodeId;
    if (targetId) focusNodeOnCanvas(targetId);
  }, [conversation.activeNodeId, focusNodeOnCanvas, selectedNodeId]);

  // Fit automatically when switching conversation, orientation, graphMode, layoutStyle, showUserTiles, or when canvas resizes
  useEffect(() => {
    const key = `${conversation.id}:${orientation}:${graphMode}:${layoutStyle}:${showUserTiles}:${hasAnyNodes ? 'nonempty' : 'empty'}`;
    if (key !== lastAutoFitKeyRef.current && hasAnyNodes) {
      lastAutoFitKeyRef.current = key;
      const frame = window.requestAnimationFrame(() => {
        fitToView();
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [conversation.id, orientation, graphMode, layoutStyle, showUserTiles, hasAnyNodes, fitToView]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = Math.round(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? 0);
      if (nextWidth > 0 && Math.abs(nextWidth - lastWidth) > 40) {
        lastWidth = nextWidth;
        fitToView();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitToView]);

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    // Prevent browser middle-click autoscroll so middle-drag cleanly pans the canvas
    if (e.button === 1) {
      e.preventDefault();
    }
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (
      suppressNextContextMenuRef.current ||
      (panOriginRef.current?.button === 2 && panOriginRef.current.maxDist > 3)
    ) {
      e.preventDefault();
      suppressNextContextMenuRef.current = false;
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const targetEl = e.target instanceof Element ? e.target : null;

    // Ctrl/Cmd + Left-click drag on empty canvas initiates marquee selection
    const isMarqueeTrigger = e.button === 0 && (e.ctrlKey || e.metaKey);

    if (isMarqueeTrigger) {
      if (
        targetEl &&
        targetEl.closest(
          '[data-graph-tile="true"], button, input, textarea, [data-node-popover="true"], [data-testid="branch-merge-bar"]'
        )
      ) {
        return;
      }
      setPopoverState(null);
      marqueeRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        active: false,
        additive: e.altKey || e.shiftKey,
        initialSelectedIds: selectedTileIds,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
      return;
    }

    // Plain Left-click drag (plus Middle/Right-click drag) pans the canvas freely
    const isPanTrigger = e.button === 0 || e.button === 1 || e.button === 2;

    if (isPanTrigger) {
      if (
        targetEl &&
        (targetEl.closest('input, textarea, [data-node-popover="true"], [data-testid="branch-merge-bar"]') ||
          (e.button === 0 && targetEl.closest('button')))
      ) {
        return;
      }
      if (e.button === 1) {
        e.preventDefault();
      }
      suppressNextContextMenuRef.current = false;
      setPopoverState(null);
      setIsPanning(true);
      panOriginRef.current = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        tx: transform.x,
        ty: transform.y,
        button: e.button,
        maxDist: 0,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = panOriginRef.current;
    if (isPanning && origin) {
      if (origin.pointerId !== e.pointerId) return;
      const dx = e.clientX - origin.x;
      const dy = e.clientY - origin.y;
      origin.maxDist = Math.max(origin.maxDist, Math.hypot(dx, dy));
      const nextX = origin.tx + dx;
      const nextY = origin.ty + dy;
      setTransform((prev) => ({
        ...prev,
        x: nextX,
        y: nextY,
      }));
      return;
    }

    const marquee = marqueeRef.current;
    if (!marquee || marquee.pointerId !== e.pointerId) return;

    const dist = Math.hypot(
      e.clientX - marquee.startClientX,
      e.clientY - marquee.startClientY
    );
    if (!marquee.active && dist > 4) {
      marquee.active = true;
    }
    if (!marquee.active) return;

    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMarqueeRect({
      left: Math.min(marquee.startClientX, e.clientX) - rect.left,
      top: Math.min(marquee.startClientY, e.clientY) - rect.top,
      width: Math.abs(e.clientX - marquee.startClientX),
      height: Math.abs(e.clientY - marquee.startClientY),
    });

    const worldRect = screenRectToWorldRect(
      { x: marquee.startClientX, y: marquee.startClientY },
      { x: e.clientX, y: e.clientY },
      rect,
      transform
    );
    const matchedIds = computeMarqueeMatchedIds(worldRect);
    const nextSelected = marquee.additive
      ? Array.from(new Set([...marquee.initialSelectedIds, ...matchedIds]))
      : matchedIds;
    setSelectedTileIds(nextSelected);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isPanning) {
      const origin = panOriginRef.current;
      if (origin && origin.pointerId !== e.pointerId) return;
      if (origin && origin.button === 2 && origin.maxDist > 3) {
        suppressNextContextMenuRef.current = true;
      }
      setIsPanning(false);
      panOriginRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture already released
      }
      return;
    }

    const marquee = marqueeRef.current;
    if (marquee && marquee.pointerId === e.pointerId) {
      if (marquee.active) {
        const el = containerRef.current;
        if (el) {
          const rect = el.getBoundingClientRect();
          const worldRect = screenRectToWorldRect(
            { x: marquee.startClientX, y: marquee.startClientY },
            { x: e.clientX, y: e.clientY },
            rect,
            transform
          );
          const matchedIds = computeMarqueeMatchedIds(worldRect);
          const nextSelected = marquee.additive
            ? Array.from(new Set([...marquee.initialSelectedIds, ...matchedIds]))
            : matchedIds;
          setSelectedTileIds(nextSelected);
        }
        setMarqueeRect(null);
      }
      marqueeRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture already released
      }
    }
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.deltaY === 0) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;

    const zoomFactor = e.deltaY < 0 ? 1.09 : 0.92;
    setTransform((prev) => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * zoomFactor));
      const worldX = (pointerX - prev.x) / prev.scale;
      const worldY = (pointerY - prev.y) / prev.scale;
      const nextX = pointerX - worldX * nextScale;
      const nextY = pointerY - worldY * nextScale;
      if (panOriginRef.current) {
        panOriginRef.current.tx += nextX - prev.x;
        panOriginRef.current.ty += nextY - prev.y;
      }
      return {
        scale: nextScale,
        x: nextX,
        y: nextY,
      };
    });
  };

  const zoomStep = (direction: 1 | -1) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const factor = direction === 1 ? 1.18 : 0.85;

    setTransform((prev) => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
      const worldX = (centerX - prev.x) / prev.scale;
      const worldY = (centerY - prev.y) / prev.scale;
      return {
        scale: nextScale,
        x: centerX - worldX * nextScale,
        y: centerY - worldY * nextScale,
      };
    });
  };

  const svgWidth = Math.max(activeBounds.maxX + 200, 1200);
  const svgHeight = Math.max(activeBounds.maxY + 200, 900);

  // Renders Option 1 (Fenster-Badges) or Option 2 (Live-Radar) overlay on a 2D tree tile
  const renderPositionMarkers = (markers: ActiveViewportMarker[] | undefined) => {
    if (!markers || markers.length === 0) return null;
    const primary = markers.find((m) => m.isFocused) ?? markers[0];

    if (positionMarkerStyle === 'badges') {
      return (
        <>
          <span
            aria-hidden="true"
            style={{
              borderColor: primary.color,
              boxShadow: primary.isFocused
                ? `0 0 0 3px ${hexToRgba(primary.color, 0.24)}`
                : `0 0 0 2px ${hexToRgba(primary.color, 0.16)}`,
            }}
            className="pointer-events-none absolute inset-0 rounded-xl border-2 transition-all"
          />
          <div className="pointer-events-none absolute -top-2.5 right-2 z-20 flex items-center gap-1">
            {markers.map((m) => (
              <span
                key={m.windowId}
                data-testid={`viewport-badge-${m.windowId}`}
                style={{ backgroundColor: m.color }}
                title={
                  m.windowLabel
                    ? `${m.windowNumber ? `${m.windowNumber} ` : ''}${m.windowLabel}${m.isFocused ? ' (Fokus)' : ''}`
                    : 'Aktuelle Position'
                }
                className={`inline-flex h-4.5 items-center gap-1 rounded-full px-1.5 font-mono text-[9.5px] font-bold text-white shadow-sm ${
                  m.isFocused ? 'ring-2 ring-white dark:ring-[#141821]' : 'opacity-95'
                }`}
              >
                {m.isFocused && (
                  <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse shrink-0" />
                )}
                <span>{m.windowNumber ?? 'Hier'}</span>
              </span>
            ))}
          </div>
        </>
      );
    }

    // Option 2: Live-Radar (colored left accent bar + pulsing radar dot(s) on left edge)
    return (
      <>
        <span
          aria-hidden="true"
          style={{
            borderColor: primary.color,
            boxShadow: primary.isFocused
              ? `0 0 0 2px ${hexToRgba(primary.color, 0.2)}`
              : undefined,
          }}
          className="pointer-events-none absolute inset-0 rounded-xl border-2 transition-all"
        />
        <span
          aria-hidden="true"
          style={{ backgroundColor: primary.color }}
          className="pointer-events-none absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r-full"
        />
        <div className="pointer-events-none absolute -left-2 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-1">
          {markers.map((m) => (
            <span
              key={m.windowId}
              data-testid={`viewport-radar-${m.windowId}`}
              title={
                m.windowLabel
                  ? `${m.windowNumber ? `${m.windowNumber} ` : ''}${m.windowLabel}${m.isFocused ? ' (Fokus)' : ''}`
                  : 'Aktuelle Position'
              }
              className="relative flex h-3.5 w-3.5 items-center justify-center"
            >
              {m.isFocused && (
                <span
                  style={{ backgroundColor: m.color }}
                  className="absolute inline-flex h-full w-full rounded-full opacity-50 animate-ping"
                />
              )}
              <span
                style={{ backgroundColor: m.color }}
                className="relative inline-flex h-3 w-3 items-center justify-center rounded-full shadow-xs ring-2 ring-white dark:ring-[#141821]"
              >
                <span className="h-1 w-1 rounded-full bg-white" />
              </span>
            </span>
          ))}
        </div>
      </>
    );
  };

  const customBgColor =
    graphBgColor && /^#[0-9a-fA-F]{6}$/.test(graphBgColor.trim())
      ? graphBgColor.trim()
      : null;
  const customBgIsDark = customBgColor ? isDarkHexColor(customBgColor) : null;
  const canvasStyle = customBgColor
    ? {
        backgroundColor: customBgColor,
        backgroundImage: customBgIsDark
          ? 'radial-gradient(circle, rgba(226, 232, 240, 0.13) 1px, transparent 1px)'
          : 'radial-gradient(circle, rgba(15, 23, 42, 0.12) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }
    : undefined;

  return (
    <section
      aria-label="2D-Baumansicht der Konversation"
      data-testid="branch-graph-2d"
      style={canvasStyle}
      className="relative flex-1 h-full overflow-hidden bg-[#F5F7FA] dark:bg-[#0B0E14] branch-canvas-grid select-none"
    >
      {/* Unified Top Toolbar: Left (Navigation + Provenance) & Right (View Mode + Orientation) — never collides! */}
      <div className="pointer-events-none absolute top-3 inset-x-3 z-20 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
          <GraphNavigationBubble
            conversation={conversation}
            activeNodeId={selectedNodeId ?? conversation.activeNodeId}
            showUserTiles={showUserTiles}
            onToggleShowUserTiles={handleToggleShowUserTiles}
            onJumpToNode={(nodeId, searchQuery) => {
              onSelectNode(nodeId, searchQuery);
              focusNodeOnCanvas(nodeId);
            }}
            onDeleteBranch={onDeleteSubtree}
          />

          {/* Mauszeiger (Provenance / Lineage) Bubble — Hover any tile to inspect its exact origin & targets */}
          <button
            type="button"
            onClick={() => {
              cancelToolbarReveal();
              setIsProvenanceMode((prev) => {
                if (prev) setHoveredProvenanceNodeId(null);
                return !prev;
              });
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={() => startToolbarReveal('provenance')}
            onMouseLeave={cancelToolbarReveal}
            aria-pressed={isProvenanceMode}
            aria-label="Herkunft-Modus: Über eine Kachel fahren, um Quell-Kacheln, Zweige und Ziele zu sehen"
            data-testid="provenance-mode-bubble"
            className={`inline-flex h-[30px] items-center justify-center rounded-full border px-2 text-xs font-medium shadow-sm backdrop-blur-sm transition-all cursor-pointer shrink-0 whitespace-nowrap ${
              isProvenanceMode
                ? 'border-emerald-500 bg-emerald-600 text-white ring-2 ring-emerald-500/30'
                : 'border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-[#141821]/95 text-slate-600 dark:text-slate-300 hover:border-emerald-400 hover:text-emerald-700 dark:hover:border-emerald-500 dark:hover:text-emerald-300'
            }`}
          >
            <MousePointer className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span
              className={`overflow-hidden transition-all duration-300 ease-out ${
                revealedToolbarId === 'provenance'
                  ? 'max-w-[110px] opacity-100 ml-1.5'
                  : 'max-w-0 opacity-0 ml-0'
              }`}
            >
              Herkunft
            </span>
          </button>
        </div>

        {/* Right: Compact Icon-Only Controls (labels expand inline after 7s hover) */}
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
          <div
            role="group"
            aria-label="Baum-Detailgrad"
            className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141821]/95 p-0.5 shadow-xs backdrop-blur-sm"
          >
            <button
              type="button"
              onClick={() => {
                cancelToolbarReveal();
                setGraphMode('detail');
              }}
              onMouseEnter={() => startToolbarReveal('detail')}
              onMouseLeave={cancelToolbarReveal}
              aria-pressed={graphMode === 'detail'}
              aria-label="Detail-Ansicht (alle Nachrichten-Kacheln)"
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                graphMode === 'detail'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span
                className={`overflow-hidden transition-all duration-300 ease-out ${
                  revealedToolbarId === 'detail'
                    ? 'max-w-[90px] opacity-100 ml-1.5'
                    : 'max-w-0 opacity-0 ml-0'
                }`}
              >
                Detail
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                cancelToolbarReveal();
                setGraphMode('entries');
              }}
              onMouseEnter={() => startToolbarReveal('entries')}
              onMouseLeave={cancelToolbarReveal}
              aria-pressed={graphMode === 'entries'}
              aria-label="Einstiegspunkte (nur Haupt-Einstiegspunkte der Zweige)"
              data-testid="graph-mode-entries-btn"
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                graphMode === 'entries'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <List className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span
                className={`overflow-hidden transition-all duration-300 ease-out ${
                  revealedToolbarId === 'entries'
                    ? 'max-w-[130px] opacity-100 ml-1.5'
                    : 'max-w-0 opacity-0 ml-0'
                }`}
              >
                Einstiegspunkte
              </span>
            </button>
          </div>

          <div ref={layoutMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                cancelToolbarReveal();
                setIsLayoutMenuOpen((prev) => !prev);
              }}
              onMouseEnter={() => startToolbarReveal('layout')}
              onMouseLeave={cancelToolbarReveal}
              aria-haspopup="menu"
              aria-expanded={isLayoutMenuOpen}
              aria-label="Baum-Anordnung und Positions-Marker wählen"
              data-testid="tree-layout-style-menu-btn"
              className="inline-flex h-[32px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141821]/95 px-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs backdrop-blur-sm transition-all whitespace-nowrap cursor-pointer"
            >
              <Columns3 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <span
                className={`inline-flex items-center gap-1 overflow-hidden transition-all duration-300 ease-out ${
                  revealedToolbarId === 'layout'
                    ? 'max-w-[140px] opacity-100 ml-1.5'
                    : 'max-w-0 opacity-0 ml-0'
                }`}
              >
                <span>
                  {graphMode === 'detail'
                    ? layoutStyle === 'spine'
                      ? 'Stamm-Achse'
                      : layoutStyle === 'symmetric'
                        ? 'Symmetrisch'
                        : 'Zweig-Säule'
                    : positionMarkerStyle === 'badges'
                      ? 'Fenster-Badges'
                      : 'Live-Radar'}
                </span>
                <ChevronDown
                  className={`h-3 w-3 text-slate-400 transition-transform ${isLayoutMenuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </span>
            </button>

            {isLayoutMenuOpen && (
              <div
                role="menu"
                aria-label="Baum-Ansicht & Positions-Marker"
                className="absolute right-0 mt-1.5 w-64 rounded-xl border border-slate-200 dark:border-slate-700/90 bg-white/98 dark:bg-[#141925]/98 p-1.5 shadow-xl backdrop-blur-md z-40 space-y-1.5"
              >
                {graphMode === 'detail' && (
                  <div className="space-y-0.5">
                    <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      Baum-Anordnung
                    </div>
                    {(
                      [
                        {
                          id: 'spine' as TreeLayoutStyle,
                          label: 'Stamm-Achse',
                          desc: 'Fortsetzungen gerade, Branches rechts',
                        },
                        {
                          id: 'symmetric' as TreeLayoutStyle,
                          label: 'Symmetrisch',
                          desc: 'Fortsetzungen mittig, Branches links & rechts',
                        },
                        {
                          id: 'column' as TreeLayoutStyle,
                          label: 'Zweig-Säule',
                          desc: 'Fortsetzungen gruppiert, Branches daneben',
                        },
                      ] as const
                    ).map((opt) => {
                      const isSelected = layoutStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          data-testid={`tree-layout-option-${opt.id}`}
                          onClick={() => handleSelectLayoutStyle(opt.id)}
                          className={`w-full flex items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                            <div className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                              {opt.desc}
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className={graphMode === 'detail' ? 'pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-0.5' : 'space-y-0.5'}>
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Positions-Marker
                  </div>
                  {(
                    [
                      {
                        id: 'badges' as TreePositionMarkerStyle,
                        label: 'Fenster-Badges',
                        desc: 'Spaltennummern (01, 02…) bzw. „Hier“ an der Kachel',
                      },
                      {
                        id: 'radar' as TreePositionMarkerStyle,
                        label: 'Live-Radar',
                        desc: 'Pulsierender Lesepunkt & farbige Seitenleiste',
                      },
                    ] as const
                  ).map((opt) => {
                    const isSelected = positionMarkerStyle === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        data-testid={`tree-position-option-${opt.id}`}
                        onClick={() => handleSelectPositionMarkerStyle(opt.id)}
                        className={`w-full flex items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                          <div className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                            {opt.desc}
                          </div>
                        </div>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div
            role="group"
            aria-label="Baum-Ausrichtung"
            className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141821]/95 p-0.5 shadow-xs backdrop-blur-sm"
          >
            <button
              type="button"
              onClick={() => {
                cancelToolbarReveal();
                setOrientation('vertical');
              }}
              onMouseEnter={() => startToolbarReveal('vertical')}
              onMouseLeave={cancelToolbarReveal}
              aria-pressed={orientation === 'vertical'}
              aria-label="Vertikales Baum-Layout"
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                orientation === 'vertical'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <ArrowDownUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span
                className={`overflow-hidden transition-all duration-300 ease-out ${
                  revealedToolbarId === 'vertical'
                    ? 'max-w-[90px] opacity-100 ml-1.5'
                    : 'max-w-0 opacity-0 ml-0'
                }`}
              >
                Vertikal
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                cancelToolbarReveal();
                setOrientation('horizontal');
              }}
              onMouseEnter={() => startToolbarReveal('horizontal')}
              onMouseLeave={cancelToolbarReveal}
              aria-pressed={orientation === 'horizontal'}
              aria-label="Horizontales Baum-Layout"
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                orientation === 'horizontal'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span
                className={`overflow-hidden transition-all duration-300 ease-out ${
                  revealedToolbarId === 'horizontal'
                    ? 'max-w-[100px] opacity-100 ml-1.5'
                    : 'max-w-0 opacity-0 ml-0'
                }`}
              >
                Horizontal
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Active Provenance Hover Summary Pill */}
      {isProvenanceMode && activeProvenance && (
        <div
          data-testid="provenance-summary-pill"
          className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-2 rounded-full border border-emerald-300/90 dark:border-emerald-700/80 bg-white/95 dark:bg-[#141821]/95 px-3 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 shadow-md backdrop-blur-sm whitespace-nowrap"
        >
          <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
          <span>
            Herkunft: <strong>{activeProvenance.sourceNodeIds.size}</strong>{' '}
            {activeProvenance.sourceNodeIds.size === 1 ? 'Kachel' : 'Kacheln'} aus{' '}
            <strong>{activeProvenance.sourceBranchRootIds.size}</strong>{' '}
            {activeProvenance.sourceBranchRootIds.size === 1 ? 'Zweig' : 'Zweigen'}
          </span>
          {activeProvenance.outgoingNodeIds.size > 0 && (
            <>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span className="text-amber-700 dark:text-amber-300">
                → {activeProvenance.outgoingNodeIds.size}{' '}
                {activeProvenance.outgoingNodeIds.size === 1 ? 'Ziel' : 'Ziele'}
              </span>
            </>
          )}
        </div>
      )}

      {/* Empty State */}
      {layout.nodes.length === 0 ? (
        <div className="flex h-full items-center justify-center p-6">
          <div className="max-w-xs text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] text-slate-500 dark:text-slate-400">
              <GitBranch className="h-5 w-5" aria-hidden="true" />
            </div>
            <h3
              className={`mt-3 font-display text-sm font-semibold ${
                customBgIsDark === null
                  ? 'text-slate-900 dark:text-slate-100'
                  : customBgIsDark
                    ? 'text-slate-100'
                    : 'text-slate-900'
              }`}
            >
              Noch kein Verzweigungsbaum
            </h3>
            <p
              className={`mt-1 text-xs leading-relaxed ${
                customBgIsDark === null
                  ? 'text-slate-500 dark:text-slate-400'
                  : customBgIsDark
                    ? 'text-slate-300'
                    : 'text-slate-600'
              }`}
            >
              Sende deine erste Nachricht im Chat. Jeder neue Branch und Sub-Branch erscheint hier
              sofort als interaktiver 2D-Knoten.
            </p>
          </div>
        </div>
      ) : (
        /* Interactive Pan, Marquee Selection & Zoom Viewport */
        <div
          ref={containerRef}
          onMouseDown={handleMouseDown}
          onContextMenu={handleContextMenu}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          onWheel={handleWheel}
          className={`relative h-full w-full ${
            isPanning
              ? 'cursor-grabbing'
              : marqueeRect || isCtrlPressed
                ? 'cursor-crosshair'
                : 'cursor-grab'
          }`}
        >
          <div
            style={{
              left: `${Math.round(transform.x)}px`,
              top: `${Math.round(transform.y)}px`,
            }}
            className="absolute"
          >
            <div
              style={{
                zoom: transform.scale,
              }}
              className="relative"
            >
              {/* SVG Thread Groups (Zweig-Säule) & Edges Layer */}
            <svg
              width={svgWidth}
              height={svgHeight}
              className="pointer-events-none overflow-visible"
              aria-hidden="true"
            >
              {graphMode === 'detail' &&
                layoutStyle === 'column' &&
                layout.threadGroups.map((group) => {
                  const groupColor = resolveNodeBranchColor(conversation, group.rootNodeId);
                  const fillColor = groupColor
                    ? hexToRgba(groupColor.color, isDarkDoc ? 0.1 : 0.24)
                    : group.isRoot
                      ? isDarkDoc
                        ? 'rgba(37, 99, 235, 0.09)'
                        : 'rgba(37, 99, 235, 0.05)'
                      : isDarkDoc
                        ? 'rgba(139, 92, 246, 0.09)'
                        : 'rgba(139, 92, 246, 0.05)';
                  const strokeColor = groupColor
                    ? darkenHex(groupColor.color, 0.65)
                    : group.isRoot
                      ? isDarkDoc
                        ? 'rgba(96, 165, 250, 0.35)'
                        : 'rgba(37, 99, 235, 0.25)'
                      : isDarkDoc
                        ? 'rgba(167, 139, 250, 0.35)'
                        : 'rgba(139, 92, 246, 0.28)';
                  const labelColor = groupColor
                    ? darkenHex(groupColor.color, isDarkDoc ? 0.9 : 0.45)
                    : group.isRoot
                      ? isDarkDoc
                        ? '#93C5FD'
                        : '#2563EB'
                      : isDarkDoc
                        ? '#C4B5FD'
                        : '#7C3AED';
                  return (
                    <g key={group.id}>
                      <rect
                        x={group.x}
                        y={group.y}
                        width={group.width}
                        height={group.height}
                        rx={16}
                        fill={fillColor}
                        stroke={strokeColor}
                        strokeWidth={group.isOnActivePath ? 1.6 : 1.2}
                      />
                      <text
                        x={group.x + 12}
                        y={group.y + 16}
                        fontSize={10}
                        fontWeight={700}
                        letterSpacing="0.03em"
                        fill={labelColor}
                      >
                        {group.label.toUpperCase()}
                      </text>
                    </g>
                  );
                })}
              {graphMode === 'entries'
                ? entryLayout.edges.map((edge) => {
                    const targetResolvedColor = resolveNodeBranchColor(conversation, edge.targetId);
                    const strokeColor = edge.isMergeEdge
                      ? '#7C3AED'
                      : targetResolvedColor
                        ? darkenHex(targetResolvedColor.color, 0.58)
                        : edge.isActive
                          ? '#2563EB'
                          : '#94A3B8';
                    return (
                      <g key={edge.id}>
                        <path
                          d={edge.path}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={edge.isMergeEdge ? 2.4 : edge.isActive ? 2.5 : targetResolvedColor ? 2.1 : 1.7}
                          strokeOpacity={edge.isMergeEdge ? 0.88 : edge.isActive ? 0.95 : targetResolvedColor ? 0.8 : 0.5}
                          strokeDasharray={edge.isMergeEdge ? '6 4' : undefined}
                          strokeLinecap="round"
                        />
                      </g>
                    );
                  })
                : layout.edges.map((edge) => {
                    const targetResolvedColor = resolveNodeBranchColor(conversation, edge.targetId);
                    const strokeColor = edge.isMergeEdge
                      ? '#7C3AED'
                      : targetResolvedColor
                        ? darkenHex(targetResolvedColor.color, 0.58)
                        : edge.isOnActivePath
                          ? '#2563EB'
                          : edge.isAbandoned
                            ? '#D97706'
                            : '#94A3B8';

                    return (
                      <g key={edge.id}>
                        <path
                          d={edge.path}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={edge.isMergeEdge ? 2.4 : edge.isOnActivePath ? 2.5 : targetResolvedColor ? 2.1 : 1.6}
                          strokeOpacity={
                            edge.isMergeEdge
                              ? 0.9
                              : edge.isOnActivePath
                                ? 0.95
                                : targetResolvedColor
                                  ? 0.78
                                  : edge.isAbandoned
                                    ? 0.55
                                    : 0.45
                          }
                          strokeDasharray={
                            edge.isMergeEdge ? '6 4' : edge.isAbandoned ? '6 5' : undefined
                          }
                          strokeLinecap="round"
                        />
                      </g>
                    );
                  })}
            </svg>

            {/* Interactive 2D Node Cards Layer */}
            {graphMode === 'entries'
              ? entryLayout.nodes.map((pEntry: PositionedEntryNode) => {
                  const { entry } = pEntry;
                  const resolvedColor = resolveNodeBranchColor(conversation, entry.rootNodeId);
                  const cardStyle = resolvedColor
                    ? {
                        backgroundColor: isDarkDoc
                          ? hexToRgba(resolvedColor.color, 0.16)
                          : hexToRgba(resolvedColor.color, 0.78),
                        borderColor: pEntry.isActive
                          ? '#2563EB'
                          : darkenHex(resolvedColor.color, isDarkDoc ? 0.75 : 0.72),
                      }
                    : undefined;

                  const entryThreadIds = entry.threadNodes.map((n) => n.id);
                  const isEntryAltSelected =
                    entryThreadIds.length > 0 &&
                    entryThreadIds.every((id) => selectedTileSet.has(id));

                  const isProvHovered =
                    activeProvenance &&
                    (activeProvenance.targetNodeId === entry.rootNodeId ||
                      entryThreadIds.includes(activeProvenance.targetNodeId));
                  const isProvSource =
                    Boolean(activeProvenance) &&
                    !isProvHovered &&
                    (activeProvenance!.sourceBranchRootIds.has(entry.rootNodeId) ||
                      entryThreadIds.some((id) => activeProvenance!.sourceNodeIds.has(id)));
                  const isProvTarget =
                    Boolean(activeProvenance) &&
                    !isProvHovered &&
                    entryThreadIds.some((id) => activeProvenance!.outgoingNodeIds.has(id));
                  const isProvDimmed =
                    Boolean(activeProvenance) && !isProvHovered && !isProvSource && !isProvTarget;

                  return (
                    <div
                      key={entry.rootNodeId}
                      data-graph-tile="true"
                      data-testid={`entry-node-${entry.rootNodeId}`}
                      style={{
                        left: `${Math.round(pEntry.x)}px`,
                        top: `${Math.round(pEntry.y)}px`,
                        width: `${pEntry.width}px`,
                        height: `${pEntry.height}px`,
                      }}
                      className={`absolute group transition-opacity ${
                        isProvDimmed ? 'opacity-25' : 'opacity-100'
                      }`}
                    >
                      <button
                        type="button"
                        onMouseEnter={() => {
                          if (isProvenanceMode) setHoveredProvenanceNodeId(entry.rootNodeId);
                        }}
                        onMouseLeave={() => {
                          if (isProvenanceMode) setHoveredProvenanceNodeId(null);
                        }}
                        onClick={(e) => {
                          if (e.altKey) {
                            e.preventDefault();
                            handleAltSelectBranchEntry(
                              entry.rootNodeId,
                              entryThreadIds,
                              e.ctrlKey || e.metaKey
                            );
                            return;
                          }
                          if ((e.ctrlKey || e.metaKey) && onCloseNodeWindow) {
                            e.preventDefault();
                            e.stopPropagation();
                            setPopoverState(null);
                            onCloseNodeWindow(entry.rootNodeId);
                            return;
                          }
                          setPopoverState(null);
                          onSelectNode(entry.leafNodeId);
                        }}
                        onDoubleClick={(e) => {
                          if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                          e.stopPropagation();
                          if (colorPrefs && onSetBranchColor && onRenameBranch) {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const selectedEntriesCount = entryLayout.nodes.filter((pe) =>
                              pe.entry.threadNodes.some((n) => selectedTileSet.has(n.id))
                            ).length;
                            const isThisEntrySelected =
                              isEntryAltSelected ||
                              entry.threadNodes.some((n) => selectedTileSet.has(n.id));
                            const isMulti = isThisEntrySelected && selectedEntriesCount > 1;
                            setPopoverState({
                              nodeId: entry.rootNodeId,
                              anchor: {
                                x: rect.left + rect.width / 2,
                                y: rect.bottom + 8,
                              },
                              multiNodeIds: isMulti ? [...selectedTileIds] : undefined,
                              selectedVisibleCount: isMulti ? selectedEntriesCount : undefined,
                            });
                          }
                        }}
                        title="Klick: zum Zweig · Doppelklick: Farbe & Titel · Alt+Klick: wählen · Strg+Alt+Klick: Bereich"
                        style={
                          isProvSource || isProvTarget
                            ? undefined
                            : isEntryAltSelected
                              ? resolvedColor
                                ? {
                                    backgroundColor: isDarkDoc
                                      ? hexToRgba(resolvedColor.color, 0.2)
                                      : hexToRgba(resolvedColor.color, 0.55),
                                  }
                                : undefined
                              : cardStyle
                        }
                        className={`w-full h-full text-left rounded-xl border px-3.5 py-2.5 flex flex-col justify-between transition-all focus-visible:outline-2 focus-visible:outline-blue-600 ${
                          isProvSource
                            ? 'bg-emerald-50/95 dark:bg-emerald-950/55 border-emerald-500 ring-2 ring-emerald-500/45 shadow-md'
                            : isProvTarget
                              ? 'bg-amber-50/95 dark:bg-amber-950/50 border-amber-500 ring-2 ring-amber-500/40 shadow-md'
                              : isEntryAltSelected
                                ? 'bg-violet-50/90 dark:bg-violet-950/50 border-violet-600 ring-2 ring-violet-500/45 shadow-sm'
                                : pEntry.isActive
                                  ? 'bg-white dark:bg-[#171E2E] border-blue-600 ring-2 ring-blue-600/20 shadow-sm'
                                  : 'bg-white/95 dark:bg-[#131823]/95 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isEntryAltSelected ? (
                              <>
                                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-violet-600 text-white shrink-0">
                                  <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                </span>
                                {resolvedColor && (
                                  <span
                                    className="h-2.5 w-2.5 rounded-full shrink-0 border"
                                    style={{
                                      backgroundColor: resolvedColor.color,
                                      borderColor: darkenHex(resolvedColor.color, 0.65),
                                    }}
                                    aria-hidden="true"
                                  />
                                )}
                              </>
                            ) : resolvedColor ? (
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0 border"
                                style={{
                                  backgroundColor: resolvedColor.color,
                                  borderColor: darkenHex(resolvedColor.color, 0.65),
                                }}
                                aria-hidden="true"
                              />
                            ) : entry.mergeParentBranchRootIds.length >= 2 ? (
                              <GitMerge
                                className="h-3 w-3 text-violet-600 dark:text-violet-400 shrink-0"
                                aria-hidden="true"
                              />
                            ) : (
                              <GitBranch
                                className="h-3 w-3 text-blue-600 dark:text-blue-400 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span className="font-display font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {entry.mergeParentBranchRootIds.length >= 2
                                ? `Merge (${entry.mergeParentBranchRootIds.length})`
                                : entry.depth === 0
                                  ? 'Hauptchat'
                                  : `Zweig · E${entry.depth}`}
                            </span>
                          </div>
                          <span
                            title={`${entry.messageCount} Nachrichten · ~${entry.totalTokens} Tokens`}
                            className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0"
                          >
                            ~{formatTokenCount(entry.totalTokens)}t
                          </span>
                        </div>

                        <p className="font-display text-xs font-semibold leading-snug text-slate-900 dark:text-slate-100 line-clamp-2">
                          {entry.title}
                        </p>

                        <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                          <span>
                            {entry.childBranchCount > 0
                              ? `${entry.childBranchCount} ${entry.childBranchCount === 1 ? 'Subzweig' : 'Subzweige'}`
                              : 'Endzweig'}
                          </span>
                          {pEntry.isActive && (
                            <span
                              className={`text-blue-600 dark:text-blue-400 font-medium transition-opacity ${
                                onDeleteSubtree ? 'group-hover:opacity-0' : ''
                              }`}
                            >
                              Aktiv
                            </span>
                          )}
                        </div>
                      </button>

                      {renderPositionMarkers(entryMarkersByRootId.get(entry.rootNodeId))}

                      {onDeleteSubtree && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPopoverState(null);
                            onDeleteSubtree(entry.rootNodeId);
                          }}
                          aria-label={
                            entry.depth === 0
                              ? `Hauptchat „${entry.title}“ und alle Sub-Branches löschen`
                              : `Branch „${entry.title}“ löschen`
                          }
                          title={
                            entry.depth === 0
                              ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                              : 'Diesen Branch (und zugehörigen Gemini-Chat) löschen'
                          }
                          data-testid={`delete-entry-node-${entry.rootNodeId}`}
                          className="absolute right-2 bottom-2 inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#192030] text-slate-400 hover:bg-red-600 hover:text-white hover:border-red-600 transition-all shadow-xs opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })
              : layout.nodes.map((pNode: PositionedNode) => {
              const { node } = pNode;
              const isSelected = selectedNodeId === node.id || pNode.isActive;
              const isBranchOrigin = branchParentId === node.id;
              const snippet = deriveBranchLabel(node.content || '…', 76);
              const resolvedColor = resolveNodeBranchColor(conversation, node.id);

              const cardStyle = resolvedColor
                ? {
                    backgroundColor: isDarkDoc
                      ? hexToRgba(resolvedColor.color, 0.16)
                      : hexToRgba(resolvedColor.color, 0.78),
                    borderColor: isSelected
                      ? '#2563EB'
                      : darkenHex(resolvedColor.color, isDarkDoc ? 0.75 : 0.72),
                  }
                : undefined;

              const parentUserNode =
                node.role === 'model' && node.parentId
                  ? conversation.nodes[node.parentId]?.role === 'user'
                    ? conversation.nodes[node.parentId]
                    : null
                  : null;
              const hiddenUserTitle =
                !showUserTiles && node.role === 'model'
                  ? node.branchLabel?.trim() ||
                    parentUserNode?.branchLabel?.trim() ||
                    (parentUserNode?.sourceQuote?.trim()
                      ? deriveBranchLabel(parentUserNode.sourceQuote, 32)
                      : undefined) ||
                    (parentUserNode ? deriveBranchLabel(parentUserNode.content, 32) : undefined) ||
                    'Gemini'
                  : null;

              const isAltSelected = selectedTileSet.has(node.id);
              const tileTokens = getNodeTokenCount(node);
              const isMergeNode =
                (node.mergeParentIds && node.mergeParentIds.length >= 2) ||
                (!showUserTiles &&
                  node.role === 'model' &&
                  Boolean(parentUserNode?.mergeParentIds && parentUserNode.mergeParentIds.length >= 2));

              const isProvHovered = activeProvenance?.targetNodeId === node.id;
              const isProvSource =
                Boolean(activeProvenance) &&
                !isProvHovered &&
                (activeProvenance!.sourceNodeIds.has(node.id) ||
                  (!showUserTiles &&
                    Boolean(parentUserNode && activeProvenance!.sourceNodeIds.has(parentUserNode.id))));
              const isProvTarget =
                Boolean(activeProvenance) &&
                !isProvHovered &&
                (activeProvenance!.outgoingNodeIds.has(node.id) ||
                  (!showUserTiles &&
                    Boolean(parentUserNode && activeProvenance!.outgoingNodeIds.has(parentUserNode.id))));
              const isProvDimmed =
                Boolean(activeProvenance) && !isProvHovered && !isProvSource && !isProvTarget;

              const handleTileClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
                if (e.altKey) {
                  e.preventDefault();
                  handleAltSelectTile(node.id, e.ctrlKey || e.metaKey);
                  return;
                }
                if ((e.ctrlKey || e.metaKey) && onCloseNodeWindow) {
                  e.preventDefault();
                  e.stopPropagation();
                  setPopoverState(null);
                  onCloseNodeWindow(node.id);
                  return;
                }
                setPopoverState(null);
                onSelectNode(node.id);
              };

              const handleTileDoubleClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
                if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.stopPropagation();
                if (colorPrefs && onSetBranchColor && onRenameBranch) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const isMulti = selectedTileSet.has(node.id) && visibleSelectedCount > 1;
                  setPopoverState({
                    nodeId: node.id,
                    anchor: {
                      x: rect.left + rect.width / 2,
                      y: rect.bottom + 8,
                    },
                    multiNodeIds: isMulti ? [...selectedTileIds] : undefined,
                    selectedVisibleCount: isMulti ? visibleSelectedCount : undefined,
                  });
                }
              };

              return (
                <div
                  key={node.id}
                  data-graph-tile="true"
                  data-testid={`graph-node-${node.id}`}
                  data-active={pNode.isOnActivePath ? 'true' : 'false'}
                  data-abandoned={pNode.isAbandoned ? 'true' : 'false'}
                  style={{
                    left: `${Math.round(pNode.x)}px`,
                    top: `${Math.round(pNode.y)}px`,
                    width: `${pNode.width}px`,
                    height: `${pNode.height}px`,
                  }}
                  className={`absolute group transition-opacity ${
                    isProvDimmed ? 'opacity-25' : 'opacity-100'
                  }`}
                >
                  <button
                    type="button"
                    onMouseEnter={() => {
                      if (isProvenanceMode) setHoveredProvenanceNodeId(node.id);
                    }}
                    onMouseLeave={() => {
                      if (isProvenanceMode) setHoveredProvenanceNodeId(null);
                    }}
                    onClick={handleTileClick}
                    onDoubleClick={handleTileDoubleClick}
                    title="Klick: zum Chat · Doppelklick: Farbe & Titel · Alt+Klick: einzelne Kachel · Strg+Alt+Klick: Bereich"
                    style={
                      isProvSource || isProvTarget
                        ? undefined
                        : isAltSelected
                          ? resolvedColor
                            ? {
                                backgroundColor: isDarkDoc
                                  ? hexToRgba(resolvedColor.color, 0.2)
                                  : hexToRgba(resolvedColor.color, 0.55),
                              }
                            : undefined
                          : cardStyle
                    }
                    aria-label={`${node.role === 'user' ? 'Du' : 'Gemini'}: ${
                      node.branchLabel ? `${node.branchLabel} — ` : ''
                    }${deriveBranchLabel(node.content, 40)}${
                      pNode.isAbandoned ? ' (Abgebrochen)' : ''
                    }`}
                    aria-pressed={isSelected || isAltSelected}
                    className={`w-full h-full text-left rounded-xl border px-3.5 py-2.5 flex flex-col justify-between transition-all focus-visible:outline-2 focus-visible:outline-blue-600 ${
                      isProvSource
                        ? 'bg-emerald-50/95 dark:bg-emerald-950/55 border-emerald-500 ring-2 ring-emerald-500/45 shadow-md'
                        : isProvTarget
                          ? 'bg-amber-50/95 dark:bg-amber-950/50 border-amber-500 ring-2 ring-amber-500/40 shadow-md'
                          : isAltSelected
                            ? 'bg-violet-50/95 dark:bg-violet-950/55 border-violet-600 ring-2 ring-violet-500/45 shadow-sm'
                            : isBranchOrigin
                              ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-600 shadow-sm'
                              : isSelected
                                ? 'bg-white dark:bg-[#171E2E] border-blue-600 ring-2 ring-blue-600/20 shadow-sm'
                                : pNode.isOnActivePath
                                  ? 'bg-white dark:bg-[#151B28] border-blue-400/70 dark:border-blue-500/50'
                                  : pNode.isAbandoned
                                    ? 'bg-slate-50/90 dark:bg-[#11151E]/90 border-dashed border-amber-500/60 opacity-85 hover:opacity-100'
                                    : 'bg-white/95 dark:bg-[#131823]/95 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {/* Top Metadata Row (Zero-pill clean text) */}
                    <div className="flex items-center justify-between gap-2 text-[11px] min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isAltSelected ? (
                          <>
                            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-violet-600 text-white shrink-0">
                              <Check className="h-2.5 w-2.5" aria-hidden="true" />
                            </span>
                            {resolvedColor && (
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0 border"
                                style={{
                                  backgroundColor: resolvedColor.color,
                                  borderColor: darkenHex(resolvedColor.color, 0.65),
                                }}
                                aria-hidden="true"
                              />
                            )}
                          </>
                        ) : isMergeNode ? (
                          <GitMerge
                            className="h-3 w-3 text-violet-600 dark:text-violet-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : resolvedColor ? (
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0 border"
                            style={{
                              backgroundColor: resolvedColor.color,
                              borderColor: darkenHex(resolvedColor.color, 0.65),
                            }}
                            aria-hidden="true"
                          />
                        ) : null}
                        {hiddenUserTitle ? (
                          <span className="font-display font-semibold truncate text-slate-900 dark:text-slate-100">
                            {hiddenUserTitle}
                          </span>
                        ) : (
                          <>
                            <span
                              className={`font-display font-semibold shrink-0 ${
                                node.role === 'user'
                                  ? 'text-slate-800 dark:text-slate-200'
                                  : 'text-blue-700 dark:text-blue-400'
                              }`}
                            >
                              {node.role === 'user' ? 'Du' : 'Gemini'}
                            </span>
                            {node.branchLabel && (
                              <>
                                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                                  ·
                                </span>
                                <span className="truncate font-medium text-slate-700 dark:text-slate-300">
                                  {node.branchLabel}
                                </span>
                              </>
                            )}
                          </>
                        )}
                      </div>

                      <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                        E{pNode.depth + 1}
                      </span>
                    </div>

                    {/* Snippet Preview */}
                    <p className="text-xs leading-snug text-slate-600 dark:text-slate-300 line-clamp-2 pr-6">
                      {snippet}
                    </p>

                    {/* Footer Status Row */}
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 dark:text-slate-500 tabular-nums pr-6">
                      <div className="flex items-center gap-1.5 truncate">
                        {isProvSource && (
                          <span className="text-emerald-700 dark:text-emerald-300 font-semibold">
                            Quelle
                          </span>
                        )}
                        {isProvTarget && (
                          <span className="text-amber-700 dark:text-amber-300 font-semibold">
                            Ziel
                          </span>
                        )}
                        {isMergeNode && !isProvSource && !isProvTarget && (
                          <span className="text-violet-600 dark:text-violet-400 font-medium">
                            Merge
                          </span>
                        )}
                        {pNode.childCount > 1 && (
                          <span className="text-blue-600 dark:text-blue-400 font-medium">
                            {pNode.childCount} Verzweigungen
                          </span>
                        )}
                        {pNode.isAbandoned && (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                            <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>Abgebrochen</span>
                          </span>
                        )}
                        {pNode.isActive && !pNode.isAbandoned && (
                          <span className="text-blue-600 dark:text-blue-400 font-medium">
                            Aktiv
                          </span>
                        )}
                      </div>
                      <span
                        title={`Geschätzte Tokens dieser Kachel: ~${tileTokens}`}
                        className="font-mono text-[9.5px] text-slate-400 dark:text-slate-400 shrink-0"
                      >
                        ~{formatTokenCount(tileTokens)}t
                      </span>
                    </div>
                  </button>

                  {renderPositionMarkers(detailMarkersByNodeId.get(node.id))}

                  {/* Quick Branch Action on Assistant Nodes (sibling to main button, never nested) */}
                  {node.role === 'model' && (
                    <button
                      type="button"
                      onClick={() => onStartBranchFrom(node.id)}
                      aria-label={`Neuen Branch ab Knoten ${deriveBranchLabel(node.content, 24)} starten`}
                      title="Neuen Branch ab hier starten"
                      className={`absolute right-2 bottom-2 inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#192030] text-blue-600 dark:text-blue-400 hover:bg-blue-600 hover:text-white hover:border-blue-600 transition-all shadow-xs ${
                        isSelected
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                      }`}
                    >
                      <GitBranchPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}

                  {/* Delete Action ONLY on Branch Entry Point Nodes ("Einstiegspunkte": Hauptbranch or Branch starts), also when user tiles are hidden */}
                  {(() => {
                    if (!onDeleteSubtree) return null;
                    const deleteEntryTargetId = isBranchEntryNode(conversation, node.id)
                      ? node.id
                      : !showUserTiles &&
                          parentUserNode &&
                          isBranchEntryNode(conversation, parentUserNode.id)
                        ? parentUserNode.id
                        : null;
                    if (!deleteEntryTargetId) return null;
                    const deleteEntryNode = conversation.nodes[deleteEntryTargetId] ?? node;
                    const isRootEntry = deleteEntryNode.parentId === null;
                    return (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPopoverState(null);
                          onDeleteSubtree(deleteEntryTargetId);
                        }}
                        aria-label={
                          isRootEntry
                            ? 'Gesamten Hauptchat und alle Sub-Branches löschen'
                            : `Branch „${deleteEntryNode.branchLabel || deriveBranchLabel(deleteEntryNode.content, 24)}“ inkl. aller Sub-Branches löschen`
                        }
                        title={
                          isRootEntry
                            ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                            : 'Diesen Branch inkl. aller darunterliegenden Sub-Branches (und zugehöriger Gemini-Chats) löschen'
                        }
                        data-testid={`delete-graph-node-${node.id}`}
                        className={`absolute ${
                          node.role === 'model' ? 'right-9 bottom-2' : 'right-2 bottom-2'
                        } inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#192030] text-slate-400 hover:bg-red-600 hover:text-white hover:border-red-600 transition-all shadow-xs opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    );
                  })()}
                </div>
              );
            })}
            </div>
          </div>
          {marqueeRect && (
            <div
              aria-hidden="true"
              data-testid="graph-marquee-rect"
              style={{
                left: `${marqueeRect.left}px`,
                top: `${marqueeRect.top}px`,
                width: `${marqueeRect.width}px`,
                height: `${marqueeRect.height}px`,
              }}
              className="pointer-events-none absolute z-30 rounded-sm border border-violet-500 bg-violet-500/15 dark:border-violet-400 dark:bg-violet-400/20"
            />
          )}
        </div>
      )}

      {/* Unified Bottom Bar: Stats Pill (left, truncates cleanly) + Zoom Controls (right) — never overlaps! */}
      {layout.nodes.length > 0 && (
        <div className="pointer-events-none absolute bottom-3 inset-x-3 z-20 flex items-end justify-between gap-2">
          <div className="min-w-0 truncate rounded-lg border border-slate-200/90 dark:border-slate-800 bg-white/90 dark:bg-[#141821]/90 px-3 py-1.5 text-[11px] text-slate-600 dark:text-slate-300 backdrop-blur-sm tabular-nums flex items-center gap-2">
            <span className="shrink-0">{stats.totalNodes} Knoten</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 shrink-0">
              ·
            </span>
            <span className="shrink-0">
              {stats.branchCount} {stats.branchCount === 1 ? 'Branch' : 'Branches'}
            </span>
            <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700 shrink-0">
              ·
            </span>
            <span className="hidden sm:inline shrink-0">Tiefe {stats.maxDepth}</span>
            {stats.abandonedCount > 0 && (
              <>
                <span aria-hidden="true" className="hidden md:inline text-slate-300 dark:text-slate-700 shrink-0">
                  ·
                </span>
                <span className="hidden md:inline text-amber-700 dark:text-amber-400 truncate">
                  {stats.abandonedCount} abgebrochen
                </span>
              </>
            )}
          </div>

          <div className="pointer-events-auto shrink-0 inline-flex items-center gap-0.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141821]/95 p-1 shadow-xs backdrop-blur-sm">
            <button
              type="button"
              onClick={() => zoomStep(-1)}
              aria-label="Herauszoomen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="w-11 text-center font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
              {Math.round(transform.scale * 100)}%
            </span>
            <button
              type="button"
              onClick={() => zoomStep(1)}
              aria-label="Hineinzoomen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <div className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
            <button
              type="button"
              onClick={focusActiveNode}
              aria-label="Aktiven Knoten zentrieren"
              title="Aktiven Knoten fokussieren"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={fitToView}
              aria-label="Gesamten Baum einpassen"
              title="Gesamten Baum einpassen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Floating Multi-Selection & Branch Merge Bar (Alt+Click on tiles) */}
      {visibleSelectedCount > 0 && mergePreview && onCreateMergedBranch && (
        <div
          data-testid="branch-merge-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          className="absolute bottom-14 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-2 max-w-[calc(100%-24px)]"
        >
          {/* Compact Selection Pill Bar */}
          <div className="inline-flex items-center gap-2 rounded-full border border-violet-300/90 dark:border-violet-700/80 bg-white/95 dark:bg-[#151A25]/95 pl-3.5 pr-1.5 py-1.5 text-xs shadow-lg backdrop-blur-md">
            <GitMerge className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" aria-hidden="true" />
            <span className="font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap tabular-nums">
              {visibleSelectedCount} {visibleSelectedCount === 1 ? 'Kachel' : 'Kacheln'}
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
            <span
              className={`font-mono text-[11px] whitespace-nowrap tabular-nums ${
                mergePreview.forceSummaryAll
                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
              title={`Summe: ~${mergePreview.rawTotalTokens} Tokens (${mergePreview.rawContextUsagePercent.toFixed(1)} % des Kontextfensters)`}
            >
              ~{formatTokenCount(mergePreview.rawTotalTokens)}t ({mergePreview.rawContextUsagePercent.toFixed(1)}%)
            </span>
            {mergePreview.forceSummaryAll && (
              <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                Auto-Summary
              </span>
            )}
            <button
              type="button"
              onClick={() => setIsMergePanelOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-violet-700 transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Zusammenführen</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedTileIds([]);
                setLastAltAnchorId(null);
                setIsMergePanelOpen(false);
              }}
              aria-label="Auswahl aufheben"
              title="Auswahl aufheben (Esc)"
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Draggable Merge-Branch Popover (rendered outside transformed containers for clean fixed positioning) */}
      {isMergePanelOpen && visibleSelectedCount > 0 && onCreateMergedBranch && (
        <MergeBranchPopover
          conversation={conversation}
          selectedTileIds={selectedTileIds}
          showUserTiles={showUserTiles}
          disabled={isStreaming}
          onClose={() => setIsMergePanelOpen(false)}
          onSubmit={(prompt, options) => {
            if (isStreaming || !onCreateMergedBranch) return;
            onCreateMergedBranch(selectedTileIds, prompt, options);
            setSelectedTileIds([]);
            setLastAltAnchorId(null);
            setIsMergePanelOpen(false);
          }}
        />
      )}

      {/* Tile Click Popup: 5 Recent/Default Colors + 6th Palette Circle + Scope Toggle + Custom Title */}
      {popoverState &&
        colorPrefs &&
        onSetBranchColor &&
        onChangeDefaultColorScope &&
        onDeleteSavedColor &&
        onRenameBranch &&
        conversation.nodes[popoverState.nodeId] && (() => {
          const isMultiMode = Boolean(
            popoverState.multiNodeIds && popoverState.multiNodeIds.length > 0
          );
          if (isMultiMode) {
            const multiIds = popoverState.multiNodeIds!;
            const resolvedColors = multiIds.map(
              (id) => resolveNodeBranchColor(conversation, id)?.color ?? null
            );
            const hasAnyColor = resolvedColors.some(Boolean);
            const firstColor = resolvedColors[0] ?? null;
            const allSameColor =
              firstColor !== null &&
              resolvedColors.every((c) => c?.toUpperCase() === firstColor.toUpperCase());
            return (
              <NodeColorTitlePopover
                anchor={popoverState.anchor}
                currentTitle=""
                currentColor={allSameColor ? firstColor : null}
                hasOwnColor={hasAnyColor}
                hasAnyColor={hasAnyColor}
                isMultiSelect={true}
                selectedCount={popoverState.selectedVisibleCount ?? multiIds.length}
                colorPrefs={colorPrefs}
                onApplyColor={(color, _scope, persistAsDefault) =>
                  onSetMultiBranchColor?.(multiIds, color ?? null, persistAsDefault)
                }
                onChangeDefaultScope={(scope) =>
                  onChangeDefaultColorScope(scope, popoverState.nodeId)
                }
                onDeleteSavedColor={onDeleteSavedColor}
                onSaveTitle={() => {}}
                onClose={() => setPopoverState(null)}
              />
            );
          }

          const clickedNode = conversation.nodes[popoverState.nodeId];
          const parentUser =
            !showUserTiles && clickedNode.role === 'model' && clickedNode.parentId
              ? conversation.nodes[clickedNode.parentId]?.role === 'user'
                ? conversation.nodes[clickedNode.parentId]
                : null
              : null;
          const titleTargetId = parentUser
            ? parentUser.id
            : findBranchRootForNode(conversation, popoverState.nodeId) ?? popoverState.nodeId;
          const titleTargetNode = conversation.nodes[titleTargetId] ?? clickedNode;
          const resolved = resolveNodeBranchColor(conversation, popoverState.nodeId);
          const nodeOwnScope =
            clickedNode.branchColor && clickedNode.branchColor !== CLEAR_COLOR_SENTINEL
              ? (clickedNode.branchColorScope ?? 'subtree')
              : undefined;
          const popoverDeleteTargetId = isBranchEntryNode(conversation, popoverState.nodeId)
            ? popoverState.nodeId
            : !showUserTiles && parentUser && isBranchEntryNode(conversation, parentUser.id)
              ? parentUser.id
              : null;
          const popoverIsRootBranch = Boolean(
            popoverDeleteTargetId && conversation.nodes[popoverDeleteTargetId]?.parentId === null
          );
          return (
            <NodeColorTitlePopover
              anchor={popoverState.anchor}
              currentTitle={titleTargetNode.branchLabel ?? ''}
              currentColor={resolved?.color ?? null}
              hasOwnColor={Boolean(resolved)}
              nodeOwnScope={nodeOwnScope}
              colorPrefs={colorPrefs}
              onApplyColor={(color, scope, persistAsDefault) =>
                onSetBranchColor(popoverState.nodeId, color, scope, persistAsDefault, parentUser?.id)
              }
              onChangeDefaultScope={(scope) =>
                onChangeDefaultColorScope(scope, popoverState.nodeId)
              }
              onDeleteSavedColor={onDeleteSavedColor}
              onSaveTitle={(title) => onRenameBranch(titleTargetId, title)}
              onOpenAsOwnWindow={
                onOpenNodeAsWindow ? () => onOpenNodeAsWindow(popoverState.nodeId) : undefined
              }
              onDeleteBranch={
                onDeleteSubtree && popoverDeleteTargetId
                  ? () => onDeleteSubtree(popoverDeleteTargetId)
                  : undefined
              }
              isRootBranch={popoverIsRootBranch}
              onClose={() => setPopoverState(null)}
            />
          );
        })()}
    </section>
  );
}
