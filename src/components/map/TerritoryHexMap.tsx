'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SettlementMarker } from '@/components/map/SettlementMarker';
import { terrainFill } from '@/components/map/terrain-colors';
import {
  computeTerritoryBorderSegments,
  computeViewBox,
  hexToPixel,
  hexVertices,
  type PixelPoint,
  type TerritoryBorderSegment,
  type ViewBox,
} from '@/components/map/hex-utils';
import { computeRiverPaths, type RiverHexInput, type RiverPath } from '@/components/map/river-utils';
import { getTerritoryMapContext, type TerritoryMapData, type TerritoryMapHexData } from '@/lib/maps/territory-map';

const HEX_SIZE_BY_VARIANT = {
  compact: 16,
  full: 22,
} as const;

interface TerritoryView {
  viewBox: ViewBox;
  hexRenderData: Array<{ hex: TerritoryMapHexData; center: PixelPoint; points: string }>;
  borderSegments: TerritoryBorderSegment[];
  riverPaths: RiverPath[];
}

interface WorldGeometry {
  hexPixels: Map<string, PixelPoint>;
  borderSegments: TerritoryBorderSegment[];
  fullView?: TerritoryView;
}

const geometryByWorld = new WeakMap<TerritoryMapHexData[], Map<number, WorldGeometry>>();

function getWorldGeometry(hexes: TerritoryMapHexData[], hexSize: number) {
  let bySize = geometryByWorld.get(hexes);
  if (!bySize) {
    bySize = new Map();
    geometryByWorld.set(hexes, bySize);
  }
  let geometry = bySize.get(hexSize);
  if (!geometry) {
    const hexPixels = new Map<string, PixelPoint>();
    for (const hex of hexes) hexPixels.set(hex.id, hexToPixel(hex.q, hex.r, hexSize));
    geometry = { hexPixels, borderSegments: computeTerritoryBorderSegments(hexes, hexPixels, hexSize) };
    bySize.set(hexSize, geometry);
  }
  return geometry;
}

export interface TerritoryMapPlacement {
  id: string;
  name: string;
  size: string;
  hexId: string | null;
  kind?: string;
  fill?: string;
}

interface TerritoryHexMapProps {
  data: TerritoryMapData;
  placements?: TerritoryMapPlacement[];
  selectedPlacementId?: string | null;
  selectableHexIds?: string[];
  variant?: 'compact' | 'full';
  showContext?: boolean;
  heightClassName?: string;
  onHexSelect?: (hexId: string) => void;
}

export function TerritoryHexMap({
  data,
  placements = [],
  selectedPlacementId = null,
  selectableHexIds,
  variant = 'compact',
  showContext = false,
  heightClassName,
  onHexSelect,
}: TerritoryHexMapProps) {
  const hexSize = HEX_SIZE_BY_VARIANT[variant];
  const placementByHexId = useMemo(
    () => new Map(placements.filter((placement) => placement.hexId).map((placement) => [placement.hexId as string, placement])),
    [placements]
  );
  const selectedPlacement = placements.find((placement) => placement.id === selectedPlacementId) ?? null;
  const selectedHexId = selectedPlacement?.hexId ?? null;
  const selectableHexIdSet = useMemo(
    () => new Set(selectableHexIds ?? data.selectableHexIds),
    [data.selectableHexIds, selectableHexIds]
  );
  const { hexes, territoryId } = data;
  const { viewBox, hexRenderData, borderSegments, riverPaths } = useMemo(() => {
    const geometry = getWorldGeometry(hexes, hexSize);
    if (showContext && geometry.fullView) return geometry.fullView;

    const context = showContext ? null : getTerritoryMapContext(hexes, territoryId);
    const framedPoints: PixelPoint[] = [];
    const hexRenderData: TerritoryView['hexRenderData'] = [];
    const riverHexInputs: RiverHexInput[] = [];
    for (const hex of hexes) {
      const center = geometry.hexPixels.get(hex.id)!;
      const inFrame = !context || hex.territoryId === territoryId || context.waterIds.has(hex.id);
      if (inFrame) framedPoints.push(center);
      if (!inFrame && (!hex.territoryId || !context?.visibleTerritoryIds.has(hex.territoryId))) continue;

      hexRenderData.push({ hex, center, points: hexVertices(center.x, center.y, hexSize) });
      for (const feature of hex.features) {
        if (feature.featureType === 'river' && feature.riverIndex != null) {
          riverHexInputs.push({
            id: hex.id,
            q: hex.q,
            r: hex.r,
            centerX: center.x,
            centerY: center.y,
            riverIndex: feature.riverIndex,
          });
        }
      }
    }

    const view = {
      viewBox: computeViewBox(framedPoints, hexSize),
      borderSegments: context
        ? geometry.borderSegments.filter((segment) => segment.territoryId && context.visibleTerritoryIds.has(segment.territoryId))
        : geometry.borderSegments,
      riverPaths: computeRiverPaths(riverHexInputs),
      hexRenderData,
    };
    if (showContext) geometry.fullView = view;
    return view;
  }, [hexes, territoryId, hexSize, showContext]);

  const MIN_ZOOM = 1;
  const MAX_ZOOM = 4;
  const ZOOM_STEP = 0.3;

  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const panOrigin = useRef({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const DRAG_THRESHOLD = 4;

  // Use ref-based wheel listener with { passive: false } to allow preventDefault
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((prev) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev - e.deltaY * 0.003)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const pendingPan = useRef(false);
  const pendingPointerId = useRef<number | null>(null);
  const pendingTarget = useRef<HTMLElement | null>(null);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (zoom <= MIN_ZOOM) return;
    isPanning.current = false;
    pendingPan.current = true;
    pendingPointerId.current = e.pointerId;
    pendingTarget.current = e.currentTarget as HTMLElement;
    panStart.current = { x: e.clientX, y: e.clientY };
    panOrigin.current = { ...pan };
  }, [zoom, pan]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!pendingPan.current && !isPanning.current) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    if (!isPanning.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      isPanning.current = true;
      pendingPan.current = false;
      if (pendingTarget.current && pendingPointerId.current != null) {
        pendingTarget.current.setPointerCapture(pendingPointerId.current);
      }
    }
    setPan({
      x: panOrigin.current.x + dx,
      y: panOrigin.current.y + dy,
    });
  }, []);

  const handlePointerUp = useCallback(() => {
    isPanning.current = false;
    pendingPan.current = false;
    pendingPointerId.current = null;
    pendingTarget.current = null;
  }, []);

  const zoomIn = useCallback(() => setZoom((prev) => Math.min(MAX_ZOOM, prev + ZOOM_STEP)), []);
  const zoomOut = useCallback(() => {
    setZoom((prev) => {
      const next = Math.max(MIN_ZOOM, prev - ZOOM_STEP);
      if (next <= MIN_ZOOM) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);
  const resetZoom = useCallback(() => { setZoom(MIN_ZOOM); setPan({ x: 0, y: 0 }); }, []);

  if (data.hexes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-ink-200/70 bg-parchment-50/70 px-4 py-6 text-center text-sm text-ink-300">
        No territory hexes available.
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative min-w-0 overflow-hidden rounded-xl border border-ink-200/80 bg-[radial-gradient(circle_at_top,_rgba(253,248,240,0.95),_rgba(236,220,184,0.9))] ${
        variant === 'full' ? 'shadow-[0_12px_30px_rgba(74,55,40,0.12)]' : ''
      } ${zoom > MIN_ZOOM ? 'touch-none cursor-grab active:cursor-grabbing' : 'touch-pan-y'}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div className="absolute top-2 right-2 z-10 flex flex-col gap-1">
        <button
          type="button"
          onClick={zoomIn}
          className="flex min-h-11 min-w-11 items-center justify-center rounded bg-parchment-50/90 text-base font-bold text-ink-600 shadow hover:bg-parchment-100 border border-ink-200/60 sm:min-h-9 sm:min-w-9 sm:text-sm"
          aria-label="Zoom in"
        >+</button>
        <button
          type="button"
          onClick={zoomOut}
          className="flex min-h-11 min-w-11 items-center justify-center rounded bg-parchment-50/90 text-base font-bold text-ink-600 shadow hover:bg-parchment-100 border border-ink-200/60 sm:min-h-9 sm:min-w-9 sm:text-sm"
          aria-label="Zoom out"
        >−</button>
        {zoom > MIN_ZOOM ? (
          <button
            type="button"
            onClick={resetZoom}
            className="flex min-h-11 min-w-11 items-center justify-center rounded bg-parchment-50/90 text-sm font-bold text-ink-600 shadow hover:bg-parchment-100 border border-ink-200/60 sm:min-h-9 sm:min-w-9 sm:text-xs"
            aria-label="Reset zoom"
          >⟲</button>
        ) : null}
      </div>
      <svg
        data-testid={`territory-map-${data.territoryId}`}
        className={heightClassName ?? (variant === 'full' ? 'h-64 w-full sm:h-72 md:h-80' : 'h-40 w-full sm:h-44')}
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
        role={onHexSelect ? 'application' : 'img'}
        aria-label={`${data.territoryName} territory map`}
        style={{
          transform: `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)`,
          transformOrigin: 'center center',
          transition: isPanning.current ? 'none' : 'transform 0.15s ease-out',
        }}
      >
        {hexRenderData.map(({ hex, center, points }) => {
          const isSelectable = selectableHexIdSet.has(hex.id);
          const isSelected = selectedHexId === hex.id;
          const placement = placementByHexId.get(hex.id) ?? null;
          const isContextHex = hex.territoryId !== territoryId && (showContext || hex.territoryId !== null);

          return (
            <g
              key={hex.id}
              data-testid={`territory-hex-${hex.id}`}
              className={isSelectable && onHexSelect ? 'cursor-pointer' : undefined}
              onClick={isSelectable && onHexSelect ? () => onHexSelect(hex.id) : undefined}
            >
              <polygon
                points={points}
                fill={isContextHex && hex.hexKind !== 'water' ? '#d3cec3' : terrainFill(hex)}
                fillOpacity={isContextHex && hex.hexKind !== 'water' ? 0.42 : isContextHex ? 0.6 : 1}
                stroke={isContextHex ? 'rgba(90, 82, 72, 0.18)' : isSelectable ? 'rgba(58, 42, 30, 0.32)' : 'rgba(58, 42, 30, 0.2)'}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              {isSelectable && onHexSelect ? (
                <polygon
                  points={points}
                  fill={isSelected ? 'rgba(196, 144, 0, 0.18)' : 'transparent'}
                  stroke={isSelected ? '#c49000' : 'rgba(196, 144, 0, 0.18)'}
                  strokeWidth={isSelected ? 2.4 : 1}
                  strokeDasharray={isSelected ? undefined : '4 5'}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {placement ? (
                <g pointerEvents="none">
                  <SettlementMarker x={center.x} y={center.y} size={placement.size} kind={placement.kind} fill={placement.fill} hexSize={hexSize} />
                  {variant === 'full' ? (
                    <text
                      x={center.x}
                      y={center.y - hexSize * 0.9}
                      fill="#4a3728"
                      fontSize="7"
                      fontWeight="700"
                      textAnchor="middle"
                    >
                      {placement.name}
                    </text>
                  ) : null}
                </g>
              ) : null}
            </g>
          );
        })}

        {borderSegments.map((segment, index) => {
          const isFocusedBorder = segment.territoryId === territoryId;

          return (
            <path
              key={`${segment.path}-${index}`}
              d={segment.path}
              fill="none"
              stroke={isFocusedBorder ? '#3a2a1e' : '#6f6a63'}
              strokeOpacity={isFocusedBorder ? 0.72 : 0.38}
              strokeWidth={isFocusedBorder ? 2 : 1.4}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          );
        })}

        {riverPaths.map((river) => (
          <g key={`river-${river.riverIndex}-${river.path.slice(0, 20)}`} pointerEvents="none">
            <path
              d={river.path}
              fill="none"
              stroke="#1a3a5a"
              strokeWidth={3.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity={0.25}
            />
            <path
              d={river.path}
              fill="none"
              stroke="#4a90c4"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity={0.8}
            />
          </g>
        ))}
      </svg>
    </div>
  );
}
