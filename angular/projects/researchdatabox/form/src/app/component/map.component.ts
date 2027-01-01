import {
  AfterViewInit,
  Component,
  ElementRef,
  InjectionToken,
  Input,
  NgZone,
  OnDestroy,
  ViewChild,
  inject,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  signal,
} from '@angular/core';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  ModifyOptions,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import {
  MapComponentName,
  MapDrawingMode,
  MapFieldComponentConfig,
  MapModelName,
  MapModelValueType,
  MapTileLayerConfig,
} from '@researchdatabox/sails-ng-common';
// Type-only imports keep these libraries out of the eager bundle.
// The runtime modules are loaded on demand by `loadMapDependencies()` below
// so a record without a map field never pays the cost of OpenLayers, terra-draw,
// terra-draw-openlayers-adapter or @tmcw/togeojson.
import type * as GeoJSON from 'geojson';
import type OLMap from 'ol/Map.js';
import type OLInteraction from 'ol/interaction/Interaction.js';
import type OLView from 'ol/View.js';
import type OLTileLayer from 'ol/layer/Tile.js';
import type OLVectorLayer from 'ol/layer/Vector.js';
import type OLVectorSource from 'ol/source/Vector.js';
import type OLXYZ from 'ol/source/XYZ.js';
import type OLGeoJSON from 'ol/format/GeoJSON.js';
import type OLFeature from 'ol/Feature.js';
import type OLCircle from 'ol/style/Circle.js';
import type OLFill from 'ol/style/Fill.js';
import type OLIcon from 'ol/style/Icon.js';
import type OLStroke from 'ol/style/Stroke.js';
import type OLStyle from 'ol/style/Style.js';
import type * as TerraDrawLibrary from 'terra-draw';
import type * as TerraDrawOpenLayersAdapterLibrary from 'terra-draw-openlayers-adapter';
import type { kml as ParseKmlToGeoJson } from '@tmcw/togeojson';
import { FormComponent } from '../form.component';
import { ConfirmationDialogService } from '../confirmation-dialog.service';

export interface MapDependencies {
  Map: typeof OLMap;
  View: typeof OLView;
  TileLayer: typeof OLTileLayer;
  VectorLayer: typeof OLVectorLayer;
  XYZ: typeof OLXYZ;
  VectorSource: typeof OLVectorSource;
  GeoJSON: typeof OLGeoJSON;
  fromLonLat: (coordinate: [number, number]) => number[];
  toLonLat: (coordinate: [number, number]) => number[];
  getUserProjection: () => any;
  extentIsEmpty: (extent: any) => boolean;
  Feature: typeof OLFeature;
  Fill: typeof OLFill;
  Stroke: typeof OLStroke;
  Circle: typeof OLCircle;
  Style: typeof OLStyle;
  Icon: typeof OLIcon;
  Projection: any;
  terraDraw: typeof TerraDrawLibrary;
  terraDrawOpenLayersAdapter: typeof TerraDrawOpenLayersAdapterLibrary;
  parseKmlToGeoJson: typeof ParseKmlToGeoJson;
}

let mapDependenciesPromise: Promise<MapDependencies> | undefined;

function loadMapDependencies(): Promise<MapDependencies> {
  if (!mapDependenciesPromise) {
    mapDependenciesPromise = (async (): Promise<MapDependencies> => {
      const [
        olMapMod,
        olViewMod,
        olTileLayerMod,
        olVectorLayerMod,
        olXyzMod,
        olVectorSourceMod,
        olGeoJsonMod,
        olProjMod,
        olExtentMod,
        olFeatureMod,
        olFillMod,
        olStrokeMod,
        olCircleMod,
        olStyleMod,
        olIconMod,
        terraDrawMod,
        terraDrawAdapterMod,
        toGeoJsonMod,
      ] = await Promise.all([
        import(/* webpackChunkName: "ol-map" */ 'ol/Map.js'),
        import(/* webpackChunkName: "ol-view" */ 'ol/View.js'),
        import(/* webpackChunkName: "ol-layer-tile" */ 'ol/layer/Tile.js'),
        import(/* webpackChunkName: "ol-layer-vector" */ 'ol/layer/Vector.js'),
        import(/* webpackChunkName: "ol-source-xyz" */ 'ol/source/XYZ.js'),
        import(/* webpackChunkName: "ol-source-vector" */ 'ol/source/Vector.js'),
        import(/* webpackChunkName: "ol-format-geojson" */ 'ol/format/GeoJSON.js'),
        import(/* webpackChunkName: "ol-proj" */ 'ol/proj.js'),
        import(/* webpackChunkName: "ol-extent" */ 'ol/extent.js'),
        import(/* webpackChunkName: "ol-feature" */ 'ol/Feature.js'),
        import(/* webpackChunkName: "ol-fill" */ 'ol/style/Fill.js'),
        import(/* webpackChunkName: "ol-stroke" */ 'ol/style/Stroke.js'),
        import(/* webpackChunkName: "ol-circle" */ 'ol/style/Circle.js'),
        import(/* webpackChunkName: "ol-style" */ 'ol/style/Style.js'),
        import(/* webpackChunkName: "ol-icon" */ 'ol/style/Icon.js'),
        import(/* webpackChunkName: "terra-draw" */ 'terra-draw'),
        import(/* webpackChunkName: "terra-draw-openlayers-adapter" */ 'terra-draw-openlayers-adapter'),
        import(/* webpackChunkName: "togeojson" */ '@tmcw/togeojson'),
      ]);

      const unwrap = <T>(mod: unknown): T => ((mod as { default?: T }).default ?? mod) as T;

      const projMod = olProjMod as typeof import('ol/proj.js');
      const extentMod = olExtentMod as typeof import('ol/extent.js');

      return {
        Map: unwrap<typeof OLMap>(olMapMod),
        View: unwrap<typeof OLView>(olViewMod),
        TileLayer: unwrap<typeof OLTileLayer>(olTileLayerMod),
        VectorLayer: unwrap<typeof OLVectorLayer>(olVectorLayerMod),
        XYZ: unwrap<typeof OLXYZ>(olXyzMod),
        VectorSource: unwrap<typeof OLVectorSource>(olVectorSourceMod),
        GeoJSON: unwrap<typeof OLGeoJSON>(olGeoJsonMod),
        fromLonLat: projMod.fromLonLat,
        toLonLat: projMod.toLonLat,
        getUserProjection: projMod.getUserProjection,
        extentIsEmpty: extentMod.isEmpty,
        Feature: unwrap<typeof OLFeature>(olFeatureMod),
        Fill: unwrap<typeof OLFill>(olFillMod),
        Stroke: unwrap<typeof OLStroke>(olStrokeMod),
        Circle: unwrap<typeof OLCircle>(olCircleMod),
        Style: unwrap<typeof OLStyle>(olStyleMod),
        Icon: unwrap<typeof OLIcon>(olIconMod),
        Projection: projMod.Projection,
        terraDraw: terraDrawMod as typeof TerraDrawLibrary,
        terraDrawOpenLayersAdapter: terraDrawAdapterMod as typeof TerraDrawOpenLayersAdapterLibrary,
        parseKmlToGeoJson: (toGeoJsonMod as { kml: typeof ParseKmlToGeoJson }).kml,
      };
    })();
    mapDependenciesPromise.catch(() => {
      mapDependenciesPromise = undefined;
    });
  }
  return mapDependenciesPromise!;
}

export const MAP_DEPENDENCIES_LOADER = new InjectionToken<() => Promise<MapDependencies>>('MAP_DEPENDENCIES_LOADER', {
  providedIn: 'root',
  factory: () => loadMapDependencies,
});

const emptyFeatureCollection = (): MapModelValueType => ({
  type: 'FeatureCollection',
  features: [],
});

interface TerraDrawDependencies {
  TerraDrawCtor?: new (...args: unknown[]) => unknown;
  AdapterCtor?: new (...args: unknown[]) => unknown;
  PointMode?: new (...args: unknown[]) => unknown;
  PolygonMode?: new (...args: unknown[]) => unknown;
  LineStringMode?: new (...args: unknown[]) => unknown;
  RectangleMode?: new (...args: unknown[]) => unknown;
  CircleMode?: new (...args: unknown[]) => unknown;
  SelectMode?: new (...args: unknown[]) => unknown;
}

type TerraDrawModeName = Exclude<MapDrawingMode, 'select'>;

type TerraDrawSelectModeOptions = {
  allowManualDeselection: boolean;
  allowManualSelection: boolean;
  flags: Record<
    string,
    {
      feature: {
        draggable: boolean;
        coordinates?: {
          draggable: boolean;
          midpoints: boolean | { draggable: boolean };
          deletable: boolean;
        };
      };
    }
  >;
  pointerDistance: number;
};

export class MapModel extends FormFieldModel<MapModelValueType> {
  protected override logName = MapModelName;
}

function expandTileUrl(url: string, subdomains?: unknown): string | string[] {
  if (!url.includes('{s}')) {
    return url;
  }
  const rawSubs =
    typeof subdomains === 'string'
      ? subdomains.split('')
      : Array.isArray(subdomains)
        ? subdomains.map(subdomain => String(subdomain))
        : [];
  const subs = rawSubs.length > 0 ? rawSubs : ['a', 'b', 'c'];
  if (subs.length === 1) {
    return url.replace('{s}', subs[0]);
  }
  return subs.map(s => url.replace('{s}', s));
}

@Component({
  selector: 'redbox-map',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div class="rb-map-wrapper">
        <div class="rb-map-frame">
          <div #mapHost class="rb-map-surface" [style.height]="mapHeight"></div>
          @if (isEditMode() && showDrawToolbar) {
            <div class="rb-map-toolbar">
              @for (mode of toolbarModes; track mode) {
                @let modeHelpId = 'rb-map-mode-help-' + mode;
                <button
                  type="button"
                  class="btn btn-light btn-sm rb-map-mode-btn"
                  [class.active]="activeMode === mode"
                  (click)="setDrawMode(mode); $any($event.currentTarget).blur()"
                  [disabled]="isDisabled"
                  [attr.title]="modeLabels[mode]"
                  [attr.aria-label]="modeLabels[mode]"
                  [attr.aria-describedby]="modeHelpId"
                >
                  <i [class]="modeIconClasses[mode]" aria-hidden="true"></i>
                  <span class="visually-hidden">{{ modeLabels[mode] }}</span>
                  <span class="visually-hidden" [id]="modeHelpId">{{ translatedModeHelpText[mode] }}</span>
                  <span
                    class="rb-map-help-popover"
                    role="tooltip"
                    aria-hidden="true"
                    [attr.data-help]="translatedModeHelpText[mode]"
                  ></span>
                </button>
              }
              @if (canSelectFeatures && hasFeatures()) {
                @let selectHelpId = 'rb-map-mode-help-select';
                <button
                  type="button"
                  class="btn btn-light btn-sm rb-map-mode-btn rb-map-select-btn"
                  [class.active]="activeMode === 'select'"
                  (click)="setDrawMode('select'); $any($event.currentTarget).blur()"
                  [disabled]="isDisabled"
                  [attr.title]="modeLabels['select']"
                  [attr.aria-label]="modeLabels['select']"
                  [attr.aria-describedby]="selectHelpId"
                >
                  <i [class]="modeIconClasses['select']" aria-hidden="true"></i>
                  <span class="visually-hidden">{{ modeLabels['select'] }}</span>
                  <span class="visually-hidden" [id]="selectHelpId">{{ translatedModeHelpText['select'] }}</span>
                  <span
                    class="rb-map-help-popover"
                    role="tooltip"
                    aria-hidden="true"
                    [attr.data-help]="translatedModeHelpText['select']"
                  ></span>
                </button>
              }
              @if (canDeleteSelectedFeatures && selectedFeatureIds.size > 0) {
                @let deleteHelpId = 'rb-map-delete-help';
                <button
                  type="button"
                  class="btn btn-outline-danger btn-sm rb-map-delete-btn"
                  (click)="deleteSelectedFeatures(); $any($event.currentTarget).blur()"
                  [disabled]="isDisabled"
                  title="Delete selected"
                  aria-label="Delete selected"
                  [attr.aria-describedby]="deleteHelpId"
                >
                  <i class="fa fa-trash" aria-hidden="true"></i>
                  <span class="visually-hidden">Delete selected</span>
                  <span class="visually-hidden" [id]="deleteHelpId">{{ deleteSelectedHelpText }}</span>
                  <span
                    class="rb-map-help-popover"
                    role="tooltip"
                    aria-hidden="true"
                    [attr.data-help]="deleteSelectedHelpText"
                  ></span>
                </button>
              }
              @if (hasFeatures()) {
                @let clearHelpId = 'rb-map-clear-help';
                <button
                  type="button"
                  class="btn btn-outline-danger btn-sm rb-map-clear-btn"
                  (click)="onClearAllClicked(); $any($event.currentTarget).blur()"
                  [disabled]="isDisabled"
                  title="Clear All"
                  aria-label="Clear All"
                  [attr.aria-describedby]="clearHelpId"
                >
                  <i class="fa fa-times-circle" aria-hidden="true"></i>
                  <span class="visually-hidden">Clear All</span>
                  <span class="visually-hidden" [id]="clearHelpId">{{ clearAllHelpText }}</span>
                  <span
                    class="rb-map-help-popover"
                    role="tooltip"
                    aria-hidden="true"
                    [attr.data-help]="clearAllHelpText"
                  ></span>
                </button>
              }
            </div>
          }
        </div>
        @if (mapError) {
          <div class="text-danger small mt-2 rb-map-error">{{ mapError }}</div>
        }
        @if (isEditMode() && enableImport) {
          <div class="rb-map-import mt-2">
            <label class="form-label">{{ importLabel }}</label>
            @if (coordinatesHelp) {
              <div class="small text-muted mb-1">{{ coordinatesHelp }}</div>
            }
            <textarea
              class="form-control"
              rows="5"
              [value]="importDataString"
              (input)="importDataString = $any($event.target).value"
              [disabled]="isDisabled"
            ></textarea>
            <div class="mt-2">
              <button
                type="button"
                class="btn btn-outline-primary btn-sm rb-map-import-btn"
                (click)="onImportClicked()"
                [disabled]="isDisabled"
              >
                Import
              </button>
              @if (importError) {
                <span class="text-danger ms-2">{{ importError }}</span>
              }
            </div>
          </div>
        }
      </div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .rb-map-wrapper {
        width: 100%;
      }

      .rb-map-frame {
        position: relative;
        width: 100%;
      }

      .rb-map-surface {
        width: 100%;
        min-height: 220px;
        border: 1px solid #d8dee6;
        border-radius: 0.4rem;
        overflow: hidden;
        background: #f9fafb;
      }

      .rb-map-toolbar {
        position: absolute;
        top: 0.75rem;
        right: 0.75rem;
        display: flex;
        flex-direction: column;
        gap: 0;
        z-index: 800;
        pointer-events: auto;
        border: 1px solid rgba(0, 0, 0, 0.25);
        border-radius: 0.25rem;
        box-shadow: 0 1px 5px rgba(0, 0, 0, 0.35);
      }

      .rb-map-mode-btn,
      .rb-map-delete-btn,
      .rb-map-clear-btn {
        position: relative;
        width: 2rem;
        height: 2rem;
        min-width: 2rem;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 0;
        background: #fff;
        color: #333;
        font-size: 0.95rem;
        line-height: 1;
      }

      .rb-map-toolbar .btn + .btn {
        border-top: 1px solid rgba(0, 0, 0, 0.18);
      }

      .rb-map-mode-btn:hover,
      .rb-map-delete-btn:hover,
      .rb-map-clear-btn:hover {
        background: #f4f4f4;
        color: #111;
      }

      .rb-map-mode-btn.active {
        background: #e9f2ff;
        color: #0b5ed7;
      }

      .rb-map-select-btn {
        margin-top: 0.35rem;
      }

      .rb-map-delete-btn,
      .rb-map-clear-btn {
        color: #333;
      }

      .rb-map-delete-btn:hover,
      .rb-map-clear-btn:hover {
        color: #8a1f11;
      }

      .rb-map-help-popover {
        position: absolute;
        top: 50%;
        right: calc(100% + 0.5rem);
        transform: translateY(-50%);
        display: none;
        width: max-content;
        max-width: 16rem;
        padding: 0.45rem 0.6rem;
        border: 1px solid rgba(0, 0, 0, 0.2);
        border-radius: 0.25rem;
        background: #fff;
        color: #212529;
        box-shadow: 0 0.25rem 0.75rem rgba(0, 0, 0, 0.2);
        font-size: 0.8125rem;
        line-height: 1.25;
        text-align: left;
        white-space: normal;
        z-index: 1000;
        pointer-events: none;
      }

      .rb-map-help-popover::after {
        content: '';
        position: absolute;
        top: 50%;
        left: 100%;
        transform: translateY(-50%);
        border-width: 0.35rem 0 0.35rem 0.35rem;
        border-style: solid;
        border-color: transparent transparent transparent #fff;
      }

      .rb-map-help-popover::before {
        content: attr(data-help);
      }

      .rb-map-mode-btn:hover .rb-map-help-popover,
      .rb-map-delete-btn:hover .rb-map-help-popover,
      .rb-map-clear-btn:hover .rb-map-help-popover {
        display: block;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class MapComponent extends FormFieldBaseComponent<MapModelValueType> implements AfterViewInit, OnDestroy {
  protected override logName = MapComponentName;
  private readonly loadMapDependencies = inject(MAP_DEPENDENCIES_LOADER);
  private readonly translationService = inject(TranslationService);
  private readonly confirmationDialogService = inject(ConfirmationDialogService);
  private readonly ngZone = inject(NgZone);
  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly hostElement = inject(ElementRef<HTMLElement>);

  @Input() public override model?: MapModel;
  @ViewChild('mapHost', { static: false }) private mapHost?: ElementRef<HTMLDivElement>;

  public mapHeight = '450px';
  public enableImport = true;
  public coordinatesHelp = '';
  public importLabel = 'Enter KML or GeoJSON';
  public importDataString = '';
  public importError = '';
  private readonly mapErrorMessage = signal('');
  public get mapError(): string {
    return this.mapErrorMessage();
  }
  public set mapError(value: string) {
    this.mapErrorMessage.set(value);
  }

  private map?: OLMap;
  private draw?: any;
  private featureLayer?: OLVectorLayer<OLVectorSource>;
  private vectorSource?: OLVectorSource;
  private vectorLayerFitPending = false;
  private pendingFeatureCollectionFit?: MapModelValueType;
  private pendingFitSize?: [number, number];
  private pendingFitStableSince = 0;
  private readonly mapFitStabilityDelayMs = 50;
  private layoutObserver?: ResizeObserver;
  private pendingFitRetryTimer?: number;
  private pendingFitRetryCount = 0;
  private readonly maxPendingFitRetries = 20;
  private mapInitialisationRetryTimer?: number;
  private mapInitialisationRetryCount = 0;
  private readonly maxMapInitialisationRetries = 20;
  private mapDeps?: MapDependencies;
  private mapInteractionStates = new Map<OLInteraction, boolean>();
  private _destroyed = false;
  private drawInitialisePending = false;
  private drawReadyObserver?: MutationObserver;
  private visibilityObserver?: IntersectionObserver;
  private center: [number, number] = [-24.67, 134.07];
  private zoom = 4;
  // Prevent very small or zero-size feature extents from using OpenLayers' default zoom of 28.
  private readonly defaultFeatureFitMaxZoom = 18;
  private readonly defaultDrawCoordinatePrecision = 15;
  private readonly maxDrawCoordinatePrecision = 15;
  private drawCoordinatePrecision = this.defaultDrawCoordinatePrecision;
  private tileLayers: MapTileLayerConfig[] = [];
  private enabledModes: MapDrawingMode[] = ['point', 'polygon', 'linestring', 'rectangle', 'circle', 'select'];
  public toolbarModes: MapDrawingMode[] = [];
  public activeMode?: MapDrawingMode;
  public showDrawToolbar = false;
  public canSelectFeatures = false;
  public canDeleteSelectedFeatures = true;
  public selectedFeatureIds = new Set<string | number>();
  public readonly modeLabels: Record<MapDrawingMode, string> = {
    point: 'Point',
    polygon: 'Polygon',
    linestring: 'Line',
    rectangle: 'Rectangle',
    circle: 'Circle',
    select: 'Select/Edit',
  };
  public readonly modeIconClasses: Record<MapDrawingMode, string> = {
    point: 'fa fa-map-marker',
    polygon: 'fa fa-object-ungroup',
    linestring: 'fa fa-minus',
    rectangle: 'fa fa-square',
    circle: 'fa fa-circle',
    select: 'fa fa-mouse-pointer',
  };
  private readonly modeHelpTextKeys: Record<MapDrawingMode, string> = {
    point: '@map-toolbar-point-help',
    polygon: '@map-toolbar-polygon-help',
    linestring: '@map-toolbar-linestring-help',
    rectangle: '@map-toolbar-rectangle-help',
    circle: '@map-toolbar-circle-help',
    select: '@map-toolbar-select-help',
  };
  private readonly modeHelpTextFallbacks: Record<MapDrawingMode, string> = {
    point: 'Add a point marker to the map.',
    polygon: 'Draw a polygon by clicking each corner, then finish the shape.',
    linestring: 'Draw a line by clicking each point along the path.',
    rectangle: 'Draw a rectangle by clicking and dragging on the map.',
    circle: 'Draw a circle by clicking and dragging on the map.',
    select: 'Select or edit existing map features.',
  };
  public translatedModeHelpText: Record<MapDrawingMode, string> = { ...this.modeHelpTextFallbacks };
  public deleteSelectedHelpText = 'Delete the selected map feature.';
  public clearAllHelpText = 'Clear all points, lines, and shapes from the map.';
  // Modern browsers provide the crypto API, so users should only see this on unusual or unsupported clients.
  private readonly featureIdUnavailableError =
    'Saved map features cannot be loaded for editing because this browser does not provide ' +
    'the crypto API required to generate map feature IDs. Please contact your administrator for assistance.';

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    const cfg = (this.componentDefinition?.config as MapFieldComponentConfig) ?? new MapFieldComponentConfig();
    this.center = Array.isArray(cfg.center) && cfg.center.length === 2 ? cfg.center : [-24.67, 134.07];
    this.zoom = Number.isFinite(cfg.zoom) ? Number(cfg.zoom) : 4;
    this.mapHeight = String(cfg.mapHeight ?? '450px');
    this.drawCoordinatePrecision =
      Number.isInteger(cfg.coordinatePrecision) &&
      Number(cfg.coordinatePrecision) >= 0 &&
      Number(cfg.coordinatePrecision) <= this.maxDrawCoordinatePrecision
        ? Number(cfg.coordinatePrecision)
        : this.defaultDrawCoordinatePrecision;
    this.tileLayers = Array.isArray(cfg.tileLayers) ? cfg.tileLayers : [];
    this.enabledModes =
      Array.isArray(cfg.enabledModes) && cfg.enabledModes.length > 0
        ? cfg.enabledModes
        : ['point', 'polygon', 'linestring', 'rectangle', 'circle', 'select'];
    this.canSelectFeatures = this.enabledModes.includes('select');
    this.canDeleteSelectedFeatures = this.enabledModes.includes('select');
    this.toolbarModes = this.enabledModes.filter(mode => mode !== 'select');
    // Default to no active drawing mode so the map starts in pan mode (terra-draw's
    // built-in "static" mode) instead of dropping markers on click-drag. The user
    // explicitly selects a drawing tool from the toolbar when they want to draw.
    this.activeMode = undefined;
    this.showDrawToolbar = this.enabledModes.length > 0;
    this.enableImport = cfg.enableImport ?? true;
    const coordinatesHelp = String(cfg.coordinatesHelp ?? '');
    this.coordinatesHelp = coordinatesHelp ? this.translateText(coordinatesHelp, coordinatesHelp) : '';
    this.translatedModeHelpText = this.translateModeHelpText();
    this.deleteSelectedHelpText = this.translateText(
      '@map-toolbar-delete-selected-help',
      'Delete the selected map feature.'
    );
    this.clearAllHelpText = this.translateText(
      '@map-toolbar-clear-all-help',
      'Clear all points, lines, and shapes from the map.'
    );
  }

  private translateModeHelpText(): Record<MapDrawingMode, string> {
    return {
      point: this.translateText(this.modeHelpTextKeys.point, this.modeHelpTextFallbacks.point),
      polygon: this.translateText(this.modeHelpTextKeys.polygon, this.modeHelpTextFallbacks.polygon),
      linestring: this.translateText(this.modeHelpTextKeys.linestring, this.modeHelpTextFallbacks.linestring),
      rectangle: this.translateText(this.modeHelpTextKeys.rectangle, this.modeHelpTextFallbacks.rectangle),
      circle: this.translateText(this.modeHelpTextKeys.circle, this.modeHelpTextFallbacks.circle),
      select: this.translateText(this.modeHelpTextKeys.select, this.modeHelpTextFallbacks.select),
    };
  }

  private translateText(key: string, fallback: string): string {
    const translated = this.translationService.t(key);
    return translated && translated !== key ? String(translated) : fallback;
  }

  override ngAfterViewInit(): void {
    super.ngAfterViewInit();
    this.installVisibilityObserver();
    void this.loadMapDependencies()
      .then(deps => {
        if (this._destroyed) {
          return;
        }
        this.mapDeps = deps;
        this.initialiseMap();
        this.requestRender();
      })
      .catch(error => {
        this.loggerService.warn(`${this.logName}: failed to load map dependencies, map will not render.`, error);
      });
  }

  ngOnDestroy(): void {
    this._destroyed = true;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = undefined;
    this.layoutObserver?.disconnect();
    this.layoutObserver = undefined;
    if (this.pendingFitRetryTimer != null) {
      globalThis.clearTimeout(this.pendingFitRetryTimer);
      this.pendingFitRetryTimer = undefined;
    }
    if (this.mapInitialisationRetryTimer != null) {
      globalThis.clearTimeout(this.mapInitialisationRetryTimer);
      this.mapInitialisationRetryTimer = undefined;
    }
    this.drawReadyObserver?.disconnect();
    this.drawReadyObserver = undefined;
    try {
      this.restoreMapInteractions();
      this.draw?.stop?.();
    } catch {
      // Ignore best-effort cleanup errors for third-party draw internals.
    }
    this.draw = undefined;
    if (this.map) {
      this.map.setTarget(undefined);
      this.map = undefined;
    }
    this.featureLayer = undefined;
    this.vectorSource = undefined;
    this.pendingFeatureCollectionFit = undefined;
    this.selectedFeatureIds.clear();
  }

  public onImportClicked(): void {
    const importedValue = this.parseImport(this.importDataString);
    if (!importedValue) {
      return;
    }
    this.clearPendingFeatureCollectionFit();
    this.importError = '';
    this.importDataString = '';
    const merged = this.mergeCollections(this.currentModelValue(), importedValue);
    let valueToFit = merged;
    if (this.isEditMode()) {
      this.pushFeaturesToDraw(importedValue.features);
      valueToFit = this.draw ? this.readValueFromDraw() : merged;
      this.updateModelValue(valueToFit);
    } else {
      this.renderValue(merged, true);
    }
    this.invalidateMap();
    if (this.isEditMode()) {
      this.scheduleFitToFeatureCollectionBounds(valueToFit);
    }
  }

  public async onClearAllClicked(): Promise<void> {
    if (this.isDisabled || !this.hasFeatures()) {
      return;
    }
    const confirmed = await this.confirmationDialogService.confirm({
      title: 'Clear map features',
      message: 'Clear all map features?',
      confirmLabel: 'Clear All',
      cancelLabel: 'Cancel',
      confirmButtonClass: 'btn btn-danger',
    });
    if (!confirmed) {
      return;
    }
    this.clearPendingFeatureCollectionFit();
    const emptyValue = emptyFeatureCollection();
    try {
      this.draw?.clear?.();
    } catch (error) {
      this.loggerService.warn(`${this.logName}: failed to clear map draw state.`, error);
    }
    this.selectedFeatureIds.clear();
    this.updateModelValue(emptyValue);
    if (!this.isEditMode()) {
      this.renderReadonlyLayer(emptyValue);
    }
    this.invalidateMap();
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);
    if (disabled) {
      this.restoreMapInteractions();
      return;
    }
    if (!disabled) {
      this.ensureDrawInitialised();
      this.updateMapInteractionsForActiveDrawMode();
    }
  }

  private initialiseMap(): void {
    if (this._destroyed) {
      return;
    }
    if (!this.mapHost?.nativeElement || this.map || !this.mapDeps) {
      if (!this.map && this.mapDeps) {
        this.scheduleMapInitialisationRetry();
      }
      return;
    }
    this.mapInitialisationRetryCount = 0;
    if (this.mapInitialisationRetryTimer != null) {
      globalThis.clearTimeout(this.mapInitialisationRetryTimer);
      this.mapInitialisationRetryTimer = undefined;
    }
    const deps = this.mapDeps;

    const tileLayerConfig = this.tileLayers[0] ?? {
      name: 'OpenStreetMap',
      url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' },
    };

    const tileOptions: Record<string, unknown> = {};
    const rawOptions = (tileLayerConfig.options ?? {}) as Record<string, unknown>;
    if (rawOptions['attribution']) {
      tileOptions['attributions'] = [rawOptions['attribution']];
    }
    if (rawOptions['maxZoom'] != null) {
      tileOptions['maxZoom'] = rawOptions['maxZoom'];
    }
    if (rawOptions['minZoom'] != null) {
      tileOptions['minZoom'] = rawOptions['minZoom'];
    }
    if (rawOptions['crossOrigin'] != null) {
      tileOptions['crossOrigin'] = rawOptions['crossOrigin'];
    }
    if (rawOptions['wrapX'] != null) {
      tileOptions['wrapX'] = rawOptions['wrapX'];
    }
    if (rawOptions['tileSize'] != null) {
      tileOptions['tileSize'] = rawOptions['tileSize'];
    }

    const resolvedUrl = expandTileUrl(tileLayerConfig.url, rawOptions['subdomains']);
    if (Array.isArray(resolvedUrl)) {
      tileOptions['urls'] = resolvedUrl;
    } else {
      tileOptions['url'] = resolvedUrl;
    }

    const tileLayer = new deps.TileLayer({
      source: new deps.XYZ(tileOptions as any),
    });

    const olView = new deps.View({
      center: deps.fromLonLat([this.center[1], this.center[0]]),
      zoom: this.zoom,
    });

    this.map = new deps.Map({
      target: this.mapHost.nativeElement,
      layers: [tileLayer],
      view: olView,
    });

    if (this.isEditMode()) {
      this.scheduleDrawInitialisation();
    } else {
      this.renderReadonlyLayer(this.currentReadonlyValue());
    }

    this.invalidateMap();
  }

  private ensureDrawInitialised(): void {
    if (this.draw || !this.map || !this.mapDeps || !this.isEditMode()) {
      return;
    }
    if (!this.hasOpenLayersEventElement()) {
      this.waitForOpenLayersEventElement();
      return;
    }
    this.drawReadyObserver?.disconnect();
    this.drawReadyObserver = undefined;
    this.removeFeatureLayer();
    this.initialiseDraw();
    try {
      const startingValue = this.currentModelValue();
      if (startingValue.features.length > 0) {
        this.pushFeaturesToDraw(startingValue.features);
        this.scheduleFitToFeatureCollectionBounds(startingValue);
      }
      this.mapError = '';
    } catch (error) {
      this.handleInitialFeatureLoadError(error);
    }
  }

  private scheduleDrawInitialisation(): void {
    if (this.drawInitialisePending || this._destroyed) {
      return;
    }
    this.drawInitialisePending = true;
    globalThis.requestAnimationFrame(() => {
      this.drawInitialisePending = false;
      this.ensureDrawInitialised();
    });
  }

  private waitForOpenLayersEventElement(): void {
    const eventContainer = this.getOpenLayersEventContainer();
    if (!eventContainer || this.drawReadyObserver || typeof MutationObserver === 'undefined') {
      return;
    }
    this.map?.updateSize();
    try {
      (this.map as any)?.renderSync?.();
    } catch (err) {
      console.warn('OpenLayers renderSync() failed; falling back to MutationObserver for draw initialisation', err);
    }
    if (this.hasOpenLayersEventElement()) {
      this.ensureDrawInitialised();
      return;
    }
    this.drawReadyObserver = new MutationObserver(() => {
      if (this.hasOpenLayersEventElement()) {
        this.drawReadyObserver?.disconnect();
        this.drawReadyObserver = undefined;
        this.ensureDrawInitialised();
      }
    });
    this.drawReadyObserver.observe(eventContainer, { childList: true, subtree: true });
  }

  private hasOpenLayersEventElement(): boolean {
    const eventContainer = this.getOpenLayersEventContainer();
    if (!eventContainer) {
      return false;
    }
    return eventContainer.querySelector('canvas') != null;
  }

  private getOpenLayersEventContainer(): HTMLElement | undefined {
    const viewport = (this.map as any)?.getViewport?.() as HTMLElement | undefined;
    return viewport ?? this.mapHost?.nativeElement;
  }

  private initialiseDraw(): void {
    if (!this.map || !this.mapDeps) {
      return;
    }

    try {
      const deps = this.getTerraDrawDependencies();
      const TerraDrawCtor = deps.TerraDrawCtor;
      const AdapterCtor = deps.AdapterCtor;
      const PointMode = deps.PointMode;
      const PolygonMode = deps.PolygonMode;
      const LineStringMode = deps.LineStringMode;
      const RectangleMode = deps.RectangleMode;
      const CircleMode = deps.CircleMode;
      const SelectMode = deps.SelectMode;
      if (!TerraDrawCtor || !AdapterCtor) {
        return;
      }

      const openLayersLib = {
        Icon: this.mapDeps.Icon,
        Fill: this.mapDeps.Fill,
        Feature: this.mapDeps.Feature,
        GeoJSON: this.mapDeps.GeoJSON,
        Style: this.mapDeps.Style,
        Circle: this.mapDeps.Circle,
        VectorLayer: this.mapDeps.VectorLayer,
        VectorSource: this.mapDeps.VectorSource,
        Stroke: this.mapDeps.Stroke,
        Projection: this.mapDeps.Projection,
        getUserProjection: this.mapDeps.getUserProjection,
        fromLonLat: this.mapDeps.fromLonLat,
        toLonLat: this.mapDeps.toLonLat,
      };

      const adapter = new AdapterCtor({
        map: this.map,
        lib: openLayersLib,
        coordinatePrecision: this.drawCoordinatePrecision,
      });
      const modes: unknown[] = [];
      if (this.enabledModes.includes('point') && PointMode) {
        modes.push(new PointMode());
      }
      if (this.enabledModes.includes('polygon') && PolygonMode) {
        modes.push(new PolygonMode());
      }
      if (this.enabledModes.includes('linestring') && LineStringMode) {
        modes.push(new LineStringMode());
      }
      if (this.enabledModes.includes('rectangle') && RectangleMode) {
        modes.push(new RectangleMode({ drawInteraction: 'click-drag' }));
      }
      if (this.enabledModes.includes('circle') && CircleMode) {
        modes.push(new CircleMode({ drawInteraction: 'click-drag' }));
      }
      if (this.enabledModes.includes('select') && SelectMode) {
        modes.push(new SelectMode(this.buildSelectModeOptions()));
      }
      if (modes.length === 0) {
        return;
      }
      this.draw = new TerraDrawCtor({
        adapter,
        modes,
      });

      this.draw.start?.();
      this.setInitialDrawMode();
      this.draw.on?.('change', (changes?: { deletedIds?: unknown[] }) => {
        this.removeDeletedSelections(changes?.deletedIds);
        const value = this.readValueFromDraw();
        this.updateModelValue(value);
      });
      this.draw.on?.('select', (id: string | number) => {
        this.selectedFeatureIds.add(id);
        this.changeDetectorRef.markForCheck();
      });
      this.draw.on?.('deselect', (id: string | number) => {
        this.selectedFeatureIds.delete(id);
        this.changeDetectorRef.markForCheck();
      });
    } catch (error) {
      this.loggerService.warn(
        `${this.logName}: failed to initialise TerraDraw, map will render without edit tooling.`,
        error
      );
    }
  }

  public setDrawMode(mode: MapDrawingMode): void {
    if (!this.draw || !this.enabledModes.includes(mode)) {
      return;
    }
    // Clicking the already-active tool toggles it off, returning the map to pan mode.
    if (this.activeMode === mode) {
      this.clearDrawMode();
      return;
    }
    this.draw.setMode?.(mode);
    this.activeMode = mode;
    this.updateMapInteractionsForActiveDrawMode();
  }

  private clearDrawMode(): void {
    this.activeMode = undefined;
    this.draw?.setMode?.('static');
    this.updateMapInteractionsForActiveDrawMode();
  }

  public hasFeatures(): boolean {
    try {
      return this.currentModelValue().features.length > 0;
    } catch {
      return (this.currentRawFeatureCollection()?.features.length ?? 0) > 0;
    }
  }

  public deleteSelectedFeatures(): void {
    if (!this.draw || this.selectedFeatureIds.size === 0 || this.isDisabled) {
      return;
    }
    const ids = Array.from(this.selectedFeatureIds);
    try {
      this.draw.removeFeatures?.(ids);
      this.selectedFeatureIds.clear();
      this.resetActiveDrawModeAfterDelete();
    } catch (error) {
      this.loggerService.warn(`${this.logName}: failed to delete selected map features.`, error);
    }
  }

  private resetActiveDrawModeAfterDelete(): void {
    if (!this.draw || !this.activeMode) {
      return;
    }
    this.draw.setMode?.(this.activeMode);
  }

  private buildSelectModeOptions(): TerraDrawSelectModeOptions {
    const drawableModes = this.enabledModes.filter((mode): mode is TerraDrawModeName => mode !== 'select');
    const flags: TerraDrawSelectModeOptions['flags'] = {};
    drawableModes.forEach(mode => {
      flags[mode] = {
        feature: {
          draggable: true,
          coordinates: {
            draggable: true,
            midpoints: { draggable: true },
            deletable: true,
          },
        },
      };
    });
    return {
      allowManualDeselection: true,
      allowManualSelection: true,
      flags,
      pointerDistance: 30,
    };
  }

  private removeDeletedSelections(deletedIds: unknown[] | undefined): void {
    if (!Array.isArray(deletedIds)) {
      return;
    }
    deletedIds.forEach(id => {
      if (typeof id === 'string' || typeof id === 'number') {
        this.selectedFeatureIds.delete(id);
      }
    });
  }

  private getTerraDrawDependencies(): TerraDrawDependencies {
    if (!this.mapDeps) {
      return {};
    }
    const terraDraw = this.mapDeps.terraDraw as any;
    const terraDrawAdapter = this.mapDeps.terraDrawOpenLayersAdapter as any;
    return {
      TerraDrawCtor: terraDraw.TerraDraw,
      AdapterCtor: terraDrawAdapter.TerraDrawOpenLayersAdapter,
      PointMode: terraDraw.TerraDrawPointMode,
      PolygonMode: terraDraw.TerraDrawPolygonMode,
      LineStringMode: terraDraw.TerraDrawLineStringMode,
      RectangleMode: terraDraw.TerraDrawRectangleMode,
      CircleMode: terraDraw.TerraDrawCircleMode,
      SelectMode: terraDraw.TerraDrawSelectMode,
    };
  }

  private createVectorSourceFromFeatureCollection(value: MapModelValueType | GeoJSON.FeatureCollection): {
    source: OLVectorSource;
    features: any[];
  } {
    const geoJsonFormat = new this.mapDeps!.GeoJSON();
    const features = geoJsonFormat.readFeatures(value as any, {
      dataProjection: 'EPSG:4326',
      featureProjection: 'EPSG:3857',
    });
    return {
      source: new this.mapDeps!.VectorSource({ features }),
      features,
    };
  }

  private renderReadonlyLayer(value: MapModelValueType | GeoJSON.FeatureCollection): void {
    if (!this.map || !this.mapDeps) {
      return;
    }
    this.removeFeatureLayer();
    const { source } = this.createVectorSourceFromFeatureCollection(value);
    this.vectorSource = source;
    this.featureLayer = new this.mapDeps.VectorLayer({
      source: this.vectorSource,
    });
    this.vectorLayerFitPending = value.features.length > 0 && this.hasLayerExtent();
    if (this.vectorLayerFitPending) {
      this.pendingFitRetryCount = 0;
    }
    this.map.addLayer(this.featureLayer);
    this.schedulePendingFitRetry();
  }

  private removeFeatureLayer(): void {
    if (this.featureLayer && this.map) {
      this.map.removeLayer(this.featureLayer);
    }
    this.featureLayer = undefined;
    this.vectorSource = undefined;
    this.vectorLayerFitPending = false;
    this.clearPendingFeatureCollectionFit();
  }

  private renderValue(value: MapModelValueType, updateModel: boolean): void {
    this.clearPendingFeatureCollectionFit();
    if (this.isEditMode()) {
      this.pushFeaturesToDraw(value.features);
      if (updateModel) {
        this.updateModelValue(this.readValueFromDraw());
      }
      return;
    }
    this.renderReadonlyLayer(value);
    if (updateModel) {
      this.updateModelValue(value);
    }
  }

  private pushFeaturesToDraw(features: unknown[]): void {
    if (!Array.isArray(features) || features.length === 0) {
      return;
    }
    if (!this.draw) {
      const currentValue = this.currentModelValue();
      this.renderReadonlyLayer({ ...currentValue, features: [...currentValue.features, ...(features as any[])] });
      return;
    }
    try {
      this.draw.addFeatures?.(features);
    } catch (error) {
      this.loggerService.warn(`${this.logName}: failed to add features to draw state.`, error);
    }
  }

  private readValueFromDraw(): MapModelValueType {
    if (!this.draw) {
      return this.currentModelValue();
    }
    const snapshot = this.draw.getSnapshot?.();
    if (snapshot && typeof snapshot === 'object' && (snapshot as any).type === 'FeatureCollection') {
      return this.normalizeFeatureCollection(snapshot);
    }
    if (Array.isArray(snapshot)) {
      return this.normalizeFeatureCollection({ type: 'FeatureCollection', features: snapshot });
    }
    return this.currentModelValue();
  }

  private updateModelValue(value: MapModelValueType): void {
    const normalized = this.normalizeFeatureCollection(value);
    this.formControl.setValue(normalized);
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
    this.changeDetectorRef.markForCheck();
  }

  private currentModelValue(): MapModelValueType {
    const controlValue = this.normalizeFeatureCollection(this.formControl.value);
    if (controlValue.features.length > 0) {
      return controlValue;
    }
    const modelValue = this.normalizeFeatureCollection(this.model?.getValue());
    if (modelValue.features.length > 0) {
      return modelValue;
    }
    return controlValue;
  }

  private currentReadonlyValue(): MapModelValueType | GeoJSON.FeatureCollection {
    return this.currentRawFeatureCollection() ?? this.currentModelValue();
  }

  private currentRawFeatureCollection(): GeoJSON.FeatureCollection | undefined {
    const controlValue = this.asRawFeatureCollection(this.formControl.value);
    if (controlValue?.features.length) {
      return controlValue;
    }
    const modelValue = this.asRawFeatureCollection(this.model?.getValue());
    if (modelValue?.features.length) {
      return modelValue;
    }
    return controlValue ?? modelValue;
  }

  private asRawFeatureCollection(value: unknown): GeoJSON.FeatureCollection | undefined {
    if (!value || typeof value !== 'object') {
      return undefined;
    }
    const source = value as { type?: unknown; features?: unknown };
    if (source.type !== 'FeatureCollection' || !Array.isArray(source.features)) {
      return undefined;
    }
    return source as GeoJSON.FeatureCollection;
  }

  private handleInitialFeatureLoadError(error: unknown): void {
    this.mapError = this.featureIdUnavailableError;
    this.loggerService.warn(`${this.logName}: failed to load saved map features into draw state.`, error);
    const rawValue = this.currentRawFeatureCollection();
    if (rawValue) {
      this.renderReadonlyLayer(rawValue);
    }
  }

  private setInitialDrawMode(): void {
    const initialMode = this.activeMode;
    if (!initialMode) {
      // No tool selected: keep terra-draw in its "static" mode so the map pans on
      // click-drag rather than drawing features.
      this.draw?.setMode?.('static');
      this.updateMapInteractionsForActiveDrawMode();
      return;
    }
    this.draw?.setMode?.(initialMode);
    this.updateMapInteractionsForActiveDrawMode();
  }

  private updateMapInteractionsForActiveDrawMode(): void {
    if (!this.map || !this.isEditMode() || this.isDisabled || !this.activeMode) {
      this.restoreMapInteractions();
      return;
    }
    if (this.activeMode !== 'rectangle' && this.activeMode !== 'circle') {
      this.restoreMapInteractions();
      return;
    }
    this.getMapInteractions().forEach(interaction => {
      if (!this.mapInteractionStates.has(interaction)) {
        this.mapInteractionStates.set(interaction, interaction.getActive?.() ?? true);
      }
      interaction.setActive?.(false);
    });
  }

  private restoreMapInteractions(): void {
    this.mapInteractionStates.forEach((wasActive, interaction) => {
      interaction.setActive?.(wasActive);
    });
    this.mapInteractionStates.clear();
  }

  private getMapInteractions(): OLInteraction[] {
    const interactions = this.map?.getInteractions?.();
    const interactionArray = Array.isArray(interactions) ? interactions : interactions?.getArray?.();
    if (!Array.isArray(interactionArray)) {
      return [];
    }
    return interactionArray.filter(
      (interaction): interaction is OLInteraction => typeof interaction?.setActive === 'function'
    );
  }

  private normalizeFeatureCollection(value: unknown): MapModelValueType {
    if (!value || typeof value !== 'object') {
      return emptyFeatureCollection();
    }
    const source = value as { type?: unknown; features?: unknown };
    if (source.type === 'FeatureCollection' && Array.isArray(source.features)) {
      return {
        type: 'FeatureCollection',
        features: this.normalizeGeoJsonFeatures(source.features),
      };
    }
    if (source.type === 'Feature') {
      return {
        type: 'FeatureCollection',
        features: this.normalizeGeoJsonFeature(source),
      };
    }
    if (this.isGeoJsonGeometry(source.type)) {
      return {
        type: 'FeatureCollection',
        features: this.featuresFromGeometry(source as GeoJSON.Geometry, {}, undefined),
      };
    }
    return emptyFeatureCollection();
  }

  private normalizeGeoJsonFeatures(features: unknown[]): MapModelValueType['features'] {
    return features.flatMap(feature => this.normalizeGeoJsonFeature(feature));
  }

  private normalizeGeoJsonFeature(feature: unknown): MapModelValueType['features'] {
    if (!feature || typeof feature !== 'object') {
      return [];
    }
    const source = feature as {
      id?: string | number;
      type?: unknown;
      properties?: unknown;
      geometry?: unknown;
    };
    if (source.type !== 'Feature' || !source.geometry || typeof source.geometry !== 'object') {
      return [];
    }
    const geometry = source.geometry as { type?: unknown };
    if (!this.isGeoJsonGeometry(geometry.type)) {
      return [];
    }
    const properties =
      source.properties && typeof source.properties === 'object' ? (source.properties as Record<string, unknown>) : {};
    return this.featuresFromGeometry(geometry as GeoJSON.Geometry, properties, source.id);
  }

  private featuresFromGeometry(
    geometry: GeoJSON.Geometry,
    properties: Record<string, unknown>,
    id: string | number | undefined,
    depth: number = 0,
    maxDepth: number = 10
  ): MapModelValueType['features'] {
    if (depth > maxDepth) {
      return [];
    }
    if (!geometry || typeof geometry !== 'object' || !geometry.type) {
      return [];
    }
    switch (geometry.type) {
      case 'Point': {
        if (!Array.isArray(geometry.coordinates)) return [];
        const coordinates = this.normalizePosition(geometry.coordinates);
        return coordinates ? [this.createDrawFeature({ type: 'Point', coordinates }, properties, id)] : [];
      }
      case 'LineString': {
        if (!Array.isArray(geometry.coordinates)) return [];
        const coordinates = this.normalizeLineStringCoordinates(geometry.coordinates);
        return coordinates.length > 0
          ? [this.createDrawFeature({ type: 'LineString', coordinates }, properties, id)]
          : [];
      }
      case 'Polygon': {
        if (!Array.isArray(geometry.coordinates)) return [];
        const coordinates = this.normalizePolygonCoordinates(geometry.coordinates);
        return coordinates.length > 0 ? [this.createDrawFeature({ type: 'Polygon', coordinates }, properties, id)] : [];
      }
      case 'MultiPoint':
        if (!Array.isArray(geometry.coordinates)) return [];
        return geometry.coordinates.flatMap(coordinates => {
          const position = this.normalizePosition(coordinates);
          return position
            ? [this.createDrawFeature({ type: 'Point', coordinates: position }, properties, undefined)]
            : [];
        });
      case 'MultiLineString':
        if (!Array.isArray(geometry.coordinates)) return [];
        return geometry.coordinates.flatMap(coordinates => {
          const lineStringCoordinates = this.normalizeLineStringCoordinates(coordinates);
          return lineStringCoordinates.length > 0
            ? [
                this.createDrawFeature(
                  { type: 'LineString', coordinates: lineStringCoordinates },
                  properties,
                  undefined
                ),
              ]
            : [];
        });
      case 'MultiPolygon':
        if (!Array.isArray(geometry.coordinates)) return [];
        return geometry.coordinates.flatMap(coordinates => {
          const polygonCoordinates = this.normalizePolygonCoordinates(coordinates);
          return polygonCoordinates.length > 0
            ? [this.createDrawFeature({ type: 'Polygon', coordinates: polygonCoordinates }, properties, undefined)]
            : [];
        });
      case 'GeometryCollection':
        if (!geometry.geometries || !Array.isArray(geometry.geometries)) return [];
        return geometry.geometries.flatMap(childGeometry =>
          this.featuresFromGeometry(childGeometry, properties, undefined, depth + 1, maxDepth)
        );
      default:
        return [];
    }
  }

  private normalizePosition(position: GeoJSON.Position | (string | number)[]): [number, number] | null {
    if (!Array.isArray(position) || position.length < 2) {
      return null;
    }

    const longitude = this.normalizePositionNumber(position[0]);
    const latitude = this.normalizePositionNumber(position[1]);

    if (longitude !== null && Number.isFinite(longitude) && latitude !== null && Number.isFinite(latitude)) {
      return [longitude, latitude];
    }
    this.loggerService.warn(`${this.logName}: invalid position`, position);
    return null;
  }

  private normalizePositionNumber(value: unknown): number | null {
    try {
      let coordinate: number;
      if (typeof value === 'number') {
        coordinate = value;
      } else if (typeof value === 'string') {
        const trimmed = value?.trim();
        if (trimmed.length > 0) {
          coordinate = Number(trimmed);
        } else {
          return null;
        }
      } else {
        return null;
      }
      return Number.isFinite(coordinate) ? Number(coordinate.toFixed(this.drawCoordinatePrecision)) : coordinate;
    } catch (err) {
      this.loggerService.error(`${this.logName}: failed to parse position value ${value}`, err);
    }
    return null;
  }

  private normalizeLineStringCoordinates(coordinates: GeoJSON.Position[]): [number, number][] {
    return coordinates.flatMap(position => {
      const normalized = this.normalizePosition(position);
      return normalized ? [normalized] : [];
    });
  }

  private normalizePolygonCoordinates(coordinates: GeoJSON.Position[][]): [number, number][][] {
    return coordinates.flatMap(ring => {
      const normalizedRing = this.normalizeLineStringCoordinates(ring);
      return normalizedRing.length > 0 ? [normalizedRing] : [];
    });
  }

  private createDrawFeature(
    geometry: GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon,
    properties: Record<string, unknown>,
    id: string | number | undefined
  ): MapModelValueType['features'][number] {
    return {
      id: this.isValidTerraDrawFeatureId(id) ? id : this.createFeatureId(),
      type: 'Feature',
      properties: {
        ...properties,
        mode: this.modeForGeometry(geometry.type),
      },
      geometry,
    } as MapModelValueType['features'][number];
  }

  private isValidTerraDrawFeatureId(id: unknown): id is string {
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  }

  private createFeatureId(): string {
    if (globalThis.crypto?.randomUUID) {
      return globalThis.crypto.randomUUID();
    }
    if (!globalThis.crypto?.getRandomValues) {
      throw new Error('Unable to generate map feature id: crypto API is unavailable');
    }
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, character =>
      (
        Number(character) ^
        (globalThis.crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(character) / 4)))
      ).toString(16)
    );
  }

  private modeForGeometry(
    type: GeoJSON.Point['type'] | GeoJSON.LineString['type'] | GeoJSON.Polygon['type']
  ): TerraDrawModeName {
    if (type === 'Point') {
      return 'point';
    }
    if (type === 'LineString') {
      return 'linestring';
    }
    return 'polygon';
  }

  private isGeoJsonGeometry(type: unknown): type is GeoJSON.Geometry['type'] {
    return (
      type === 'Point' ||
      type === 'MultiPoint' ||
      type === 'LineString' ||
      type === 'MultiLineString' ||
      type === 'Polygon' ||
      type === 'MultiPolygon' ||
      type === 'GeometryCollection'
    );
  }

  private parseImport(value: string): MapModelValueType | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) {
      this.importError = '';
      return null;
    }
    try {
      if (trimmed.startsWith('<')) {
        if (!this.mapDeps) {
          this.importError = 'Map import is not ready yet, please try again in a moment.';
          return null;
        }
        const xmlDoc = new DOMParser().parseFromString(trimmed, 'text/xml');
        if (xmlDoc.querySelector('parsererror')) {
          throw new Error('Invalid XML');
        }
        const converted = this.mapDeps.parseKmlToGeoJson(xmlDoc);
        const normalized = this.normalizeFeatureCollection(converted);
        if (normalized.features.length === 0) {
          this.importError = 'Entered text does not contain any supported map features';
          return null;
        }
        return normalized;
      }
      const parsed = JSON.parse(trimmed);
      const normalized = this.normalizeFeatureCollection(parsed);
      if (normalized.features.length === 0) {
        this.importError = 'Entered text does not contain any supported map features';
        return null;
      }
      return normalized;
    } catch {
      this.importError = 'Entered text is not valid KML or GeoJSON';
      return null;
    }
  }

  private mergeCollections(currentValue: MapModelValueType, importedValue: MapModelValueType): MapModelValueType {
    return {
      type: 'FeatureCollection',
      features: [...(currentValue.features ?? []), ...(importedValue.features ?? [])],
    };
  }

  private installVisibilityObserver(): void {
    const hostElement = this.hostElement.nativeElement;
    if (typeof IntersectionObserver !== 'undefined') {
      this.visibilityObserver = new IntersectionObserver(
        entries => {
          if (entries[0]?.isIntersecting) {
            this.ngZone.run(() => this.handleMapLayoutChange());
          }
        },
        { threshold: 0.1 }
      );
      this.visibilityObserver.observe(hostElement);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.layoutObserver = new ResizeObserver(() => {
        this.ngZone.run(() => this.handleMapLayoutChange());
      });
      this.layoutObserver.observe(hostElement);
    }
  }

  private handleMapLayoutChange(): void {
    if (this._destroyed) {
      return;
    }
    if (!this.map && this.mapDeps && this.mapHost?.nativeElement) {
      this.initialiseMap();
      return;
    }
    if (this.map) {
      const targetChanged = this.attachMapToCurrentHost();
      if (targetChanged) {
        this.pendingFitRetryCount = 0;
        this.pendingFitSize = undefined;
        this.pendingFitStableSince = 0;
      } else {
        this.rearmPendingFitRetryForLayoutChange();
      }
      this.invalidateMap();
    }
  }

  private attachMapToCurrentHost(): boolean {
    const mapHost = this.mapHost?.nativeElement;
    if (!this.map || !mapHost) {
      return false;
    }
    const currentTarget = (this.map as any).getTargetElement?.() as HTMLElement | undefined;
    const targetChanged = currentTarget !== mapHost;
    if (targetChanged) {
      this.map.setTarget(mapHost);
    }
    return targetChanged;
  }

  private rearmPendingFitRetryForLayoutChange(): void {
    if (!this.hasPendingMapFit() || this.pendingFitRetryCount < this.maxPendingFitRetries) {
      return;
    }
    const mapElement = this.mapHost?.nativeElement;
    if (!mapElement) {
      return;
    }
    const currentSize: [number, number] = [mapElement.clientWidth, mapElement.clientHeight];
    const hasRenderableSize = currentSize[0] > 0 && currentSize[1] > 0;
    const dimensionsChanged =
      !this.pendingFitSize || this.pendingFitSize[0] !== currentSize[0] || this.pendingFitSize[1] !== currentSize[1];
    if (hasRenderableSize && dimensionsChanged) {
      this.pendingFitRetryCount = 0;
    }
  }

  private scheduleMapInitialisationRetry(): void {
    if (
      this.map ||
      !this.mapDeps ||
      this.mapInitialisationRetryTimer != null ||
      this.mapInitialisationRetryCount >= this.maxMapInitialisationRetries
    ) {
      return;
    }
    this.mapInitialisationRetryTimer = globalThis.setTimeout(() => {
      this.mapInitialisationRetryTimer = undefined;
      if (this.map || !this.mapDeps) {
        return;
      }
      this.mapInitialisationRetryCount += 1;
      this.initialiseMap();
    }, 100);
  }

  private invalidateMap(): void {
    if (!this.map) {
      return;
    }
    globalThis.requestAnimationFrame?.(() => this.runPendingFitPass());
    globalThis.setTimeout(() => this.runPendingFitPass(), 0);
  }

  private runPendingFitPass(): void {
    this.map?.updateSize();
    if (this.vectorSource && this.vectorLayerFitPending && this.hasStableMapSizeForFit()) {
      this.vectorLayerFitPending = !this.fitToLayerBounds();
    }
    this.fitPendingFeatureCollectionBounds();
    this.schedulePendingFitRetry();
  }

  private hasStableMapSizeForFit(): boolean {
    const mapElement = this.mapHost?.nativeElement;
    if (!mapElement) {
      this.pendingFitSize = undefined;
      this.pendingFitStableSince = 0;
      return false;
    }
    const currentSize: [number, number] = [mapElement.clientWidth, mapElement.clientHeight];
    if (
      !this.pendingFitSize ||
      this.pendingFitSize[0] !== currentSize[0] ||
      this.pendingFitSize[1] !== currentSize[1]
    ) {
      this.pendingFitSize = currentSize;
      const hasRenderableSize = currentSize[0] > 0 && currentSize[1] > 0;
      this.pendingFitStableSince = hasRenderableSize ? Date.now() : 0;
      return false;
    }
    if (currentSize[0] <= 0 || currentSize[1] <= 0) {
      return false;
    }
    return Date.now() - this.pendingFitStableSince >= this.mapFitStabilityDelayMs;
  }

  private hasPendingMapFit(): boolean {
    return this.vectorLayerFitPending || this.pendingFeatureCollectionFit != null;
  }

  private clearPendingFeatureCollectionFit(): void {
    this.pendingFeatureCollectionFit = undefined;
  }

  private schedulePendingFitRetry(): void {
    if (
      !this.hasPendingMapFit() ||
      this.pendingFitRetryTimer != null ||
      this.pendingFitRetryCount >= this.maxPendingFitRetries
    ) {
      return;
    }
    this.pendingFitRetryTimer = globalThis.setTimeout(() => {
      this.pendingFitRetryTimer = undefined;
      if (!this.hasPendingMapFit()) {
        return;
      }
      this.pendingFitRetryCount += 1;
      this.invalidateMap();
    }, 100);
  }

  private hasLayerExtent(): boolean {
    if (!this.vectorSource || !this.mapDeps) {
      return false;
    }
    const extent = this.vectorSource.getExtent();
    return extent != null && !this.mapDeps.extentIsEmpty(extent);
  }

  private fitToLayerBounds(): boolean {
    const source = this.vectorSource;
    if (!this.map || !this.mapDeps || !source || !this.hasLayerExtent()) {
      return false;
    }
    try {
      const extent = source.getExtent();
      if (extent == null) {
        return false;
      }
      this.map.getView().fit(extent, { padding: [12, 12, 12, 12], maxZoom: this.getFeatureFitMaxZoom() });
    } catch (error) {
      this.mapError ||= this.translateText('@map-feature-fit-error', 'Saved map features could not be displayed.');
      this.loggerService.warn(`${this.logName}: failed to fit map layer bounds.`, error);
    }
    return true;
  }

  private scheduleFitToFeatureCollectionBounds(value: MapModelValueType): void {
    if (!this.map || !this.mapDeps || value.features.length === 0) {
      return;
    }
    this.pendingFeatureCollectionFit = value;
    this.pendingFitRetryCount = 0;
    globalThis.requestAnimationFrame?.(() => this.fitPendingFeatureCollectionBounds());
    globalThis.setTimeout(() => this.fitPendingFeatureCollectionBounds(), 0);
  }

  private fitPendingFeatureCollectionBounds(): void {
    if (!this.pendingFeatureCollectionFit || !this.hasStableMapSizeForFit()) {
      return;
    }
    const value = this.pendingFeatureCollectionFit;
    if (this.fitToFeatureCollectionBounds(value)) {
      this.pendingFeatureCollectionFit = undefined;
      this.pendingFitRetryCount = 0;
    }
    this.schedulePendingFitRetry();
  }

  private fitToFeatureCollectionBounds(value: MapModelValueType): boolean {
    if (!this.map || !this.mapDeps || value.features.length === 0) {
      return false;
    }
    try {
      const { source } = this.createVectorSourceFromFeatureCollection(value);
      const extent = source.getExtent();
      if (extent != null && !this.mapDeps.extentIsEmpty(extent)) {
        this.map.getView().fit(extent, { padding: [24, 24, 24, 24], maxZoom: this.getFeatureFitMaxZoom() });
      }
    } catch (error) {
      this.mapError ||= this.translateText('@map-feature-fit-error', 'Saved map features could not be displayed.');
      this.loggerService.warn(`${this.logName}: failed to fit map feature collection bounds.`, error);
    }
    // Empty or invalid feature collections are handled without retrying indefinitely.
    return true;
  }

  private getFeatureFitMaxZoom(): number {
    const rawConfiguredMaxZoom = this.tileLayers[0]?.options?.['maxZoom'];
    const configuredMaxZoom =
      typeof rawConfiguredMaxZoom === 'number'
        ? rawConfiguredMaxZoom
        : typeof rawConfiguredMaxZoom === 'string' && rawConfiguredMaxZoom.trim().length > 0
          ? Number(rawConfiguredMaxZoom)
          : NaN;
    if (Number.isFinite(configuredMaxZoom)) {
      return Math.min(this.defaultFeatureFitMaxZoom, Math.max(0, configuredMaxZoom));
    }
    return this.defaultFeatureFitMaxZoom;
  }

  public isEditMode(): boolean {
    return this.getFormComponent.editMode() && !this.isReadonly;
  }
}
