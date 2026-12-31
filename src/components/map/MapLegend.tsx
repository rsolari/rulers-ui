'use client';

interface RealmLegendEntry {
  name: string;
  color: string;
  isPlayer?: boolean;
}

interface MapLegendProps {
  terrainColors: Record<string, string>;
  realms?: RealmLegendEntry[];
}

const LEGEND_ORDER = [
  'flat_grassland',
  'flat_farmland',
  'flat_forest_deciduous',
  'flat_forest_deciduous_heavy',
  'flat_forest_jungle',
  'flat_swamp',
  'flat_desert_sandy',
  'flat_desert_rocky',
  'hills',
  'hills_grassy',
  'hills_forest_deciduous',
  'hills_forest_jungle',
  'mountains',
  'mountains_forest_deciduous',
  'mountains_forest_jungle',
  'badlands',
  'sea',
  'lake',
];

const TERRAIN_LABELS: Record<string, string> = {
  flat_grassland: 'Grassland',
  flat_farmland: 'Farmland',
  flat_forest_deciduous: 'Deciduous Forest',
  flat_forest_deciduous_heavy: 'Deep Deciduous Forest',
  flat_forest_jungle: 'Jungle',
  flat_swamp: 'Swamp',
  flat_desert_sandy: 'Sandy Desert',
  flat_desert_rocky: 'Rocky Desert',
  hills: 'Hills',
  hills_grassy: 'Grassy Hills',
  hills_forest_deciduous: 'Forested Hills',
  hills_forest_jungle: 'Jungle Hills',
  mountains: 'Mountains',
  mountains_forest_deciduous: 'Forested Mountains',
  mountains_forest_jungle: 'Jungle Mountains',
  badlands: 'Badlands',
  sea: 'Sea',
  lake: 'Lake',
};

export function MapLegend({ terrainColors, realms = [] }: MapLegendProps) {
  return (
    <details className="absolute left-4 top-4 z-20 w-72 max-w-[calc(100%-2rem)] rounded-md border border-ink-200 bg-parchment-50/95 shadow-lg backdrop-blur-sm">
      <summary className="cursor-pointer px-4 py-2.5 font-heading text-sm font-semibold text-ink-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">
        Map Legend
      </summary>
      <div className="max-h-[60vh] space-y-4 overflow-y-auto px-4 pb-4 text-sm">
        <div className="grid grid-cols-2 gap-2">
          {LEGEND_ORDER.map((terrain) => (
            <div key={terrain} className="flex items-center gap-2">
              <span
                className="h-3.5 w-3.5 shrink-0 rounded-sm border border-ink-200"
                style={{ backgroundColor: terrainColors[terrain] }}
              />
              <span>{TERRAIN_LABELS[terrain] ?? terrain}</span>
            </div>
          ))}
        </div>
        {realms.length > 0 ? (
          <div>
            <p className="mb-1.5 font-semibold text-ink-500">Realms</p>
            <div className="grid grid-cols-2 gap-2">
              {realms.map((realm) => (
                <div key={realm.name} className="flex items-center gap-2">
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-sm"
                    style={{
                      backgroundColor: realm.color,
                      border: realm.isPlayer ? '2px solid #c49000' : `2px solid ${realm.color}`,
                      boxShadow: realm.isPlayer ? '0 0 4px #c49000' : undefined,
                    }}
                  />
                  <span className="truncate">
                    {realm.name}
                    {realm.isPlayer ? <span className="ml-1 text-xs text-amber-700">(you)</span> : null}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}
