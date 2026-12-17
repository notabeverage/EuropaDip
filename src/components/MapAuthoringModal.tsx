import { Download, X } from 'lucide-react';
import type { EuropaMap } from '../shared/types.ts';

interface MapAuthoringModalProps {
  currentMap?: EuropaMap;
  onClose: () => void;
}

const SAMPLE_SCHEMA = `{
  "id": "europa-custom-v1",
  "name": "Hand-Crafted Europa Theatre",
  "layerRadii": { "ocean": 3.25, "caves": 3.85, "surface": 4.35 },
  "layerShells": {
    "ocean": { "inner": 2.10, "outer": 3.25 },
    "caves": { "inner": 3.254, "outer": 3.85 },
    "surface": { "inner": 3.854, "outer": 4.35 }
  },
  "provinces": [
    {
      "id": "surface-con",
      "code": "CON",
      "name": "Conamara Chaos",
      "layer": "surface",
      "terrain": "ice-land",
      "isCoastal": true,
      "isSupplyCenter": true,
      "centroid": { "x": 0.42, "y": 0.71, "z": 0.56 },
      "polygon": [
        { "x": 0.35, "y": 0.78, "z": 0.51 },
        { "x": 0.50, "y": 0.74, "z": 0.45 },
        { "x": 0.48, "y": 0.62, "z": 0.62 }
      ],
      "neighbors": ["surface-thr", "surface-bel"],
      "tunnelsTo": ["caves-c01"]
    }
  ],
  "tunnels": [
    {
      "id": "tun-sc-1",
      "fromProvinceId": "surface-con",
      "toProvinceId": "caves-c01",
      "fromLayer": "surface",
      "toLayer": "caves",
      "anchorDirection": { "x": 0.42, "y": 0.71, "z": 0.56 },
      "label": "CON ↕ C01"
    }
  ]
}`;

export function MapAuthoringModal({ currentMap, onClose }: MapAuthoringModalProps) {
  function handleDownloadTemplate() {
    if (!currentMap) return;
    const blob = new Blob([JSON.stringify(currentMap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'europa-voronoi-template.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[88vh] bg-[#0D141E] border border-slate-700/80 rounded-lg flex flex-col shadow-2xl">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-100">
              Hand-Crafting Organic 3-Layer Spherical Maps
            </h2>
            <p className="text-xs text-slate-400">
              Recommended pipelines to replace the Voronoi prototype with bespoke hand-drawn Europa borders
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-200 border border-slate-800 rounded"
            title="Close Guide"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto tactical-scroll space-y-5 text-sm text-slate-300">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 bg-[#070B10] border border-slate-800/80 rounded-md">
              <div className="text-xs font-semibold text-sky-300 mb-1.5">
                01. Vector Equirectangular SVG
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Trace organic borders in Inkscape or Illustrator on a 3600×1800 canvas (representing longitude -180°..180° and latitude -90°..90°) using three stacked artboards for Surface, Caves, and Ocean. Convert path points to unit-sphere XYZ vectors and avoid tight tiny polygons near the poles.
              </p>
            </div>

            <div className="p-4 bg-[#070B10] border border-slate-800/80 rounded-md">
              <div className="text-xs font-semibold text-amber-300 mb-1.5">
                02. QGIS Topological GeoJSON
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Use QGIS with topological editing and snapping enabled so shared province edges share identical vertices with zero gaps or overlaps. Export GeoJSON (WGS84), compute shared-edge neighbor pairs in a short Node script, and project (lon, lat) onto the unit sphere.
              </p>
            </div>

            <div className="p-4 bg-[#070B10] border border-slate-800/80 rounded-md">
              <div className="text-xs font-semibold text-emerald-300 mb-1.5">
                03. Blender Spherical Sculpting
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Start from an Icosphere (subdivision 3–4) in Blender, group faces into organic territories with Material Slots or Face Maps, and export each region&apos;s boundary loop directly in 3D spherical coordinates—eliminating equirectangular polar distortion completely.
              </p>
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold text-slate-200 mb-2">
              Practical Tips for Three-Layer Diplomacy Balance
            </div>
            <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-5">
              <li>
                Align Surface lineae (fracture ridges) above Ice Cave networks so vertical tunnels feel geographically earned and easy to trace in All Layers transparent view.
              </li>
              <li>
                Place coastal ice shelves and flooded caverns near ocean-tunnel chokepoints to reward Cruiser and Submarine convoy chains.
              </li>
              <li>
                Keep polygon vertex spacing around 3°–6° along borders so great-circle subdivision in the 3D engine stays lightweight and smooth.
              </li>
            </ul>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-200">
                Target JSON Map Schema (Drop-in Replacement for Voronoi Generator)
              </span>
              {currentMap && (
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-[#15202E] hover:bg-[#1C2B3D] text-sky-300 border border-slate-700 rounded whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Current Voronoi JSON
                </button>
              )}
            </div>
            <pre className="p-3.5 bg-[#070B10] border border-slate-800 rounded font-mono text-[11px] text-slate-300 overflow-x-auto leading-relaxed">
              {SAMPLE_SCHEMA}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
