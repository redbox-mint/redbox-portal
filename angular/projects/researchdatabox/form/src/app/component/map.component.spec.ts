import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { MAP_DEPENDENCIES_LOADER, MapComponent } from './map.component';
import { ConfirmationDialogService } from '../confirmation-dialog.service';

describe('MapComponent', () => {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let fakeMap: any;
  let fakeDraw: any;
  let drawFeatures: unknown[];
  let fakeView: any;
  let fakeRenderSync: jasmine.Spy;
  let fakeVectorLayer: any;
  let fakeVectorSource: any;
  let fakeGeoJSONFormat: any;
  let fakeGeoJSONReadFeatures: jasmine.Spy;
  let fakeFromLonLat: jasmine.Spy;
  let fakeIsEmpty: jasmine.Spy;
  let fakeMapCreatesCanvas: boolean;
  let fakeMapCreatesCanvasOnRenderSync: boolean;
  let fakeMapTarget: HTMLElement | undefined;
  let fakeAdapterCtor: jasmine.Spy;
  let drawListeners: Record<string, Function[]>;
  let fakeSelectModeOptions: unknown[];
  let fakeModeInstances: any[];
  let fakeXYZInstances: any[];
  let fakeMapInteractions: any[];

  function appendOpenLayersCanvas(target: HTMLElement | undefined): void {
    if (!target?.appendChild || target.querySelector('canvas')) {
      return;
    }
    const viewport = document.createElement('div');
    viewport.className = 'ol-viewport';
    viewport.appendChild(document.createElement('canvas'));
    target.appendChild(viewport);
  }

  // OpenLayers-style fake constructors
  function FakeMapCtor(this: any, opts: any) {
    this.target = opts.target;
    Object.defineProperty(this.target, 'clientWidth', { configurable: true, value: 729 });
    Object.defineProperty(this.target, 'clientHeight', { configurable: true, value: 450 });
    fakeMapTarget = opts.target;
    this.layers = opts.layers;
    this.view = opts.view;
    this.updateSize = jasmine.createSpy('updateSize');
    this.setTarget = jasmine.createSpy('setTarget');
    this.addLayer = jasmine.createSpy('addLayer');
    this.removeLayer = jasmine.createSpy('removeLayer');
    this.getView = jasmine.createSpy('getView').and.returnValue(fakeView);
    this.getViewport = jasmine.createSpy('getViewport').and.returnValue(this.target);
    this.renderSync = fakeRenderSync;
    if (fakeMapCreatesCanvas) {
      appendOpenLayersCanvas(this.target);
    }
    Object.assign(this, fakeMap);
    return this;
  }

  function FakeViewCtor(this: any, opts: any) {
    this.center = opts.center;
    this.zoom = opts.zoom;
    this.fit = jasmine.createSpy('fit');
    Object.assign(this, fakeView);
    return this;
  }

  function FakeTileLayerCtor(this: any, opts: any) {
    this.source = opts.source;
  }

  function FakeXYZCtor(this: any, opts: any) {
    Object.assign(this, opts);
    fakeXYZInstances.push(this);
  }

  function FakeVectorLayerCtor(this: any, opts: any) {
    this.source = opts.source;
    Object.assign(this, fakeVectorLayer);
    return this;
  }

  function FakeVectorSourceCtor(this: any, opts: any) {
    this.features = opts?.features ?? [];
    this.getExtent = jasmine.createSpy('getExtent').and.returnValue([0, 0, 1, 1]);
    Object.assign(this, fakeVectorSource);
    return this;
  }

  function getToolbarButtons(fixture: any): HTMLButtonElement[] {
    return Array.from(fixture.nativeElement.querySelectorAll('.rb-map-mode-btn')) as HTMLButtonElement[];
  }

  function getButtonLabel(button: HTMLButtonElement): string {
    return button.getAttribute('aria-label') ?? '';
  }

  function mapFormConfig(config: Record<string, unknown>): FormConfigFrame {
    return {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: { class: 'MapComponent', config },
          model: { class: 'MapModel', config: { defaultValue: { type: 'FeatureCollection', features: [] } } },
        },
      ],
    };
  }

  beforeEach(async () => {
    drawFeatures = [];
    drawListeners = {};
    fakeSelectModeOptions = [];
    fakeModeInstances = [];
    fakeXYZInstances = [];
    fakeMapInteractions = [
      {
        getActive: jasmine.createSpy('getActive').and.returnValue(true),
        setActive: jasmine.createSpy('setActive'),
      },
      {
        getActive: jasmine.createSpy('getActive').and.returnValue(false),
        setActive: jasmine.createSpy('setActive'),
      },
    ];
    fakeMapCreatesCanvas = true;
    fakeMapCreatesCanvasOnRenderSync = false;
    fakeMapTarget = undefined;
    fakeRenderSync = jasmine.createSpy('renderSync').and.callFake(() => {
      if (fakeMapCreatesCanvasOnRenderSync) {
        appendOpenLayersCanvas(fakeMapTarget);
      }
    });
    fakeIsEmpty = jasmine.createSpy('isEmpty').and.returnValue(false);
    fakeFromLonLat = jasmine.createSpy('fromLonLat').and.callFake((coord: [number, number]) => coord);

    fakeView = {
      fit: jasmine.createSpy('fit'),
    };

    fakeMap = {
      updateSize: jasmine.createSpy('updateSize'),
      setTarget: jasmine.createSpy('setTarget'),
      addLayer: jasmine.createSpy('addLayer'),
      removeLayer: jasmine.createSpy('removeLayer'),
      getView: jasmine.createSpy('getView').and.returnValue(fakeView),
      getInteractions: jasmine.createSpy('getInteractions').and.returnValue({
        getArray: () => fakeMapInteractions,
      }),
    };

    fakeVectorLayer = {
      addTo: jasmine.createSpy('addTo'),
    };

    fakeVectorSource = {
      features: [],
      getExtent: jasmine.createSpy('getExtent').and.returnValue([0, 0, 1, 1]),
    };

    fakeGeoJSONReadFeatures = jasmine.createSpy('readFeatures').and.returnValue([]);
    fakeGeoJSONFormat = function FakeGeoJSONFormat(this: any) {
      this.readFeatures = fakeGeoJSONReadFeatures;
    };

    fakeDraw = {
      start: jasmine.createSpy('start'),
      stop: jasmine.createSpy('stop'),
      on: jasmine.createSpy('on').and.callFake((eventName: string, listener: Function) => {
        drawListeners[eventName] = drawListeners[eventName] ?? [];
        drawListeners[eventName].push(listener);
      }),
      setMode: jasmine.createSpy('setMode'),
      addFeatures: jasmine.createSpy('addFeatures').and.callFake((features: unknown[]) => {
        drawFeatures.push(...features.filter((feature: any) => feature?.id != null && feature?.properties?.mode));
      }),
      clear: jasmine.createSpy('clear').and.callFake(() => {
        drawFeatures = [];
        drawListeners['change']?.forEach(listener => listener({}));
      }),
      removeFeatures: jasmine.createSpy('removeFeatures').and.callFake((ids: unknown[]) => {
        drawFeatures = drawFeatures.filter((feature: any) => !ids.includes(feature.id));
        drawListeners['change']?.forEach(listener => listener({ deletedIds: ids }));
      }),
      getSnapshot: jasmine.createSpy('getSnapshot').and.callFake(() => ({
        type: 'FeatureCollection',
        features: [...drawFeatures],
      })),
    };

    function FakeTerraDrawCtor(this: unknown) {
      return fakeDraw;
    }
    fakeAdapterCtor = jasmine.createSpy('TerraDrawOpenLayersAdapter');
    function FakeAdapterCtor(this: unknown) {
      fakeAdapterCtor();
      return {};
    }
    function fakeModeCtor(modeName: string) {
      return function FakeModeCtor(this: unknown, options?: unknown) {
        const mode = { modeName, options };
        fakeModeInstances.push(mode);
        return mode;
      };
    }
    function FakeSelectModeCtor(this: unknown, options: unknown) {
      const mode = { modeName: 'select', options };
      fakeSelectModeOptions.push(options);
      fakeModeInstances.push(mode);
      return mode;
    }

    const mapDependencies = {
      Map: FakeMapCtor as any,
      View: FakeViewCtor as any,
      TileLayer: FakeTileLayerCtor as any,
      VectorLayer: FakeVectorLayerCtor as any,
      XYZ: FakeXYZCtor as any,
      VectorSource: FakeVectorSourceCtor as any,
      GeoJSON: fakeGeoJSONFormat as any,
      fromLonLat: fakeFromLonLat,
      toLonLat: jasmine.createSpy('toLonLat'),
      getUserProjection: jasmine.createSpy('getUserProjection'),
      extentIsEmpty: fakeIsEmpty,
      Feature: function FakeFeature() {} as any,
      Fill: function FakeFill() {} as any,
      Stroke: function FakeStroke() {} as any,
      Circle: function FakeCircle() {} as any,
      Style: function FakeStyle() {} as any,
      Icon: function FakeIcon() {} as any,
      Projection: function FakeProjection() {} as any,
      terraDraw: {
        TerraDraw: FakeTerraDrawCtor,
        TerraDrawPointMode: fakeModeCtor('point'),
        TerraDrawPolygonMode: fakeModeCtor('polygon'),
        TerraDrawLineStringMode: fakeModeCtor('linestring'),
        TerraDrawRectangleMode: fakeModeCtor('rectangle'),
        TerraDrawCircleMode: fakeModeCtor('circle'),
        TerraDrawSelectMode: FakeSelectModeCtor,
      },
      terraDrawOpenLayersAdapter: {
        TerraDrawOpenLayersAdapter: fakeAdapterCtor,
      },
      parseKmlToGeoJson: () => ({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-122.681944, 45.52, 0] },
            properties: { name: 'Portland' },
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-43.196389, -22.908333, 0] },
            properties: { name: 'Rio de Janeiro' },
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [28.976018, 41.01224, 0] },
            properties: { name: 'Istanbul' },
          },
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-21.933333, 64.133333, 0] },
            properties: { name: 'Reykjavik' },
          },
          {
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-122.681944, 45.52, 0],
                  [-43.196389, -22.908333, 0],
                  [28.976018, 41.01224, 0],
                  [-21.933333, 64.133333, 0],
                  [-122.681944, 45.52, 0],
                ],
              ],
            },
            properties: { name: 'Simple Polygon' },
          },
        ],
      }),
    } as any;

    await createTestbedModule({
      declarations: {
        MapComponent: MapComponent,
      },
      providers: {
        MAP_DEPENDENCIES_LOADER: {
          provide: MAP_DEPENDENCIES_LOADER,
          useValue: () => Promise.resolve(mapDependencies),
        },
      },
    });
  });

  it('should create component', () => {
    const fixture = TestBed.createComponent(MapComponent);
    const component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('exposes toolbar help text to assistive technology', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enabledModes: ['point', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    const pointButton = fixture.nativeElement.querySelector('.rb-map-mode-btn') as HTMLButtonElement;
    const helpId = pointButton.getAttribute('aria-describedby');
    expect(helpId).toBe('rb-map-mode-help-point');
    expect(fixture.nativeElement.querySelector(`#${helpId}`)?.textContent).toContain('Add a point marker to the map.');
  });

  it('imports GeoJSON and updates form model value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [153.02, -27.47] },
          properties: { name: 'Brisbane' },
        },
      ],
    });
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect(modelValue?.type).toBe('FeatureCollection');
    expect((modelValue?.features ?? []).length).toBe(1);
    expect(modelValue.features[0].id).toMatch(uuidV4Pattern);
    expect(modelValue.features[0].properties.mode).toBe('point');
  });

  it('appends imported GeoJSON without duplicating existing draw features', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    id: 'feature-1',
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: { name: 'Melbourne', mode: 'point' },
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    fakeDraw.addFeatures.calls.reset();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [153.02, -27.47] },
      properties: { name: 'Brisbane' },
    });
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    expect(fakeDraw.addFeatures).toHaveBeenCalledOnceWith([
      jasmine.objectContaining({
        properties: jasmine.objectContaining({ name: 'Brisbane', mode: 'point' }),
      }),
    ]);
    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect(modelValue.features.map((feature: any) => feature.properties.name)).toEqual(['Melbourne', 'Brisbane']);
    expect(modelValue.features[1].id).toMatch(uuidV4Pattern);
  });

  it('imports a single GeoJSON feature snippet', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [146.82, -19.25] },
      properties: { name: 'Townsville' },
    });
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect(modelValue?.type).toBe('FeatureCollection');
    expect((modelValue?.features ?? []).length).toBe(1);
    expect(modelValue.features[0].properties.name).toBe('Townsville');
    expect(modelValue.features[0].properties.mode).toBe('point');
  });

  it('imports a raw GeoJSON geometry snippet', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'Point',
      coordinates: [146.82, -19.25],
    });
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect((modelValue?.features ?? []).length).toBe(1);
    expect(modelValue.features[0].geometry.type).toBe('Point');
    expect(modelValue.features[0].properties.mode).toBe('point');
  });

  it('imports KML and updates form model value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    fakeView.fit.calls.reset();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = `<?xml version="1.0" encoding="utf-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Portland</name>
      <Point>
        <coordinates>-122.681944,45.52,0</coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>Rio de Janeiro</name>
      <Point>
        <coordinates>-43.196389,-22.908333,0</coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>Istanbul</name>
      <Point>
        <coordinates>28.976018,41.01224,0</coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>Reykjavik</name>
      <Point>
        <coordinates>-21.933333,64.133333,0</coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>Simple Polygon</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>-122.681944,45.52,0
            -43.196389,-22.908333,0
            28.976018,41.01224,0
            -21.933333,64.133333,0
            -122.681944,45.52,0</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect((modelValue?.features ?? []).length).toBe(5);
    expect(modelValue.features.map((feature: any) => feature.properties.name)).toEqual([
      'Portland',
      'Rio de Janeiro',
      'Istanbul',
      'Reykjavik',
      'Simple Polygon',
    ]);
    expect(modelValue.features.map((feature: any) => feature.properties.mode)).toEqual([
      'point',
      'point',
      'point',
      'point',
      'polygon',
    ]);
    expect(modelValue.features.every((feature: any) => uuidV4Pattern.test(feature.id))).toBeTrue();
    expect(modelValue.features[0].geometry.coordinates).toEqual([-122.681944, 45.52]);
    expect(modelValue.features[4].geometry.coordinates[0][0]).toEqual([-122.681944, 45.52]);
    expect(fakeView.fit).toHaveBeenCalledWith([0, 0, 1, 1], { padding: [24, 24, 24, 24], maxZoom: 18 });
  });

  it('expands GeoJSON multi-geometries into draw-compatible features', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'Feature',
      geometry: {
        type: 'MultiPoint',
        // Should allow string coordinates.
        coordinates: [
          [153.02, -27.47],
          ['146.82', '-19.25'],
        ],
      },
      properties: { name: 'Queensland sites', mode: 'polygon' },
    });
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();

    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect((modelValue?.features ?? []).length).toBe(2);
    expect(modelValue.features.map((feature: any) => feature.geometry.type)).toEqual(['Point', 'Point']);
    expect(
      modelValue.features.every((feature: any) => uuidV4Pattern.test(feature.id) && feature.properties.mode === 'point')
    ).toBeTrue();
    expect(modelValue.features.map((feature: any) => feature.geometry.coordinates)).toEqual([
      [153.02, -27.47],
      [146.82, -19.25],
    ]);
  });

  it('imports mixed multi-line, multi-polygon and geometry collection features', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(mapFormConfig({ enableImport: true }), {
      editMode: true,
    } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Paths' },
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [150, -27],
                [151, -28],
              ],
              [
                [152, -29],
                [153, -30],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { name: 'Areas' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [
                [
                  [150, -27],
                  [151, -27],
                  [150, -27],
                ],
              ],
              [
                [
                  [152, -29],
                  [153, -29],
                  [152, -29],
                ],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { name: 'Collection' },
          geometry: {
            type: 'GeometryCollection',
            geometries: [
              { type: 'Point', coordinates: [154, -31] },
              {
                type: 'LineString',
                coordinates: [
                  [154, -31],
                  [155, -32],
                ],
              },
            ],
          },
        },
      ],
    });
    textarea.dispatchEvent(new Event('input'));
    (fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement).click();
    await fixture.whenStable();

    const coverage = formComponent.form?.get('map_coverage')?.value;
    if (!coverage) throw new Error('Expected map coverage');
    const features = coverage.features;
    expect(features.map((feature: any) => feature.geometry.type)).toEqual([
      'LineString',
      'LineString',
      'Polygon',
      'Polygon',
      'Point',
      'LineString',
    ]);
    expect(features.map((feature: any) => feature.properties.name)).toEqual([
      'Paths',
      'Paths',
      'Areas',
      'Areas',
      'Collection',
      'Collection',
    ]);
    expect(features.every((feature: any) => uuidV4Pattern.test(feature.id))).toBeTrue();
  });

  it('throws a controlled error when map feature ids cannot be generated', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    const { formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });

    try {
      expect(() => (mapComponent as any).createFeatureId()).toThrowError(
        'Unable to generate map feature id: crypto API is unavailable'
      );
    } finally {
      if (cryptoDescriptor) {
        Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
      }
    }
  });

  it('renders translated coordinates help text', async () => {
    const translationService = TestBed.inject(TranslationService as any) as any;
    spyOn(translationService, 't').and.callFake((key: string) => {
      if (key === '@dataPublication-geospatial-coordinates-help') {
        return 'Enter or paste translated KML or GeoJSON help.';
      }
      return key;
    });
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              coordinatesHelp: '@dataPublication-geospatial-coordinates-help',
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Enter or paste translated KML or GeoJSON help.');
    expect(fixture.nativeElement.textContent).not.toContain('@dataPublication-geospatial-coordinates-help');
  });

  it('shows invalid import error for malformed payload', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = '{broken';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
    importButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement.textContent ?? '').includes('Entered text is not valid KML or GeoJSON')).toBeTrue();
  });

  it('rejects empty GeoJSON and malformed or unsupported KML without changing the map', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(mapFormConfig({ enableImport: true }), {
      editMode: true,
    } as any);
    const component = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    const importText = async (value: string) => {
      const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
      textarea.value = value;
      textarea.dispatchEvent(new Event('input'));
      const importButton = fixture.nativeElement.querySelector('.rb-map-import-btn') as HTMLButtonElement;
      importButton.click();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    await importText(JSON.stringify({ type: 'FeatureCollection', features: [] }));
    expect(fixture.nativeElement.textContent).toContain('Entered text does not contain any supported map features');

    await importText('<kml>');
    expect(fixture.nativeElement.textContent).toContain('Entered text is not valid KML or GeoJSON');

    spyOn((component as any).mapDeps, 'parseKmlToGeoJson').and.returnValue({ type: 'FeatureCollection', features: [] });
    await importText('<kml/>');
    expect(fixture.nativeElement.textContent).toContain('Entered text does not contain any supported map features');
    expect(formComponent.form?.controls['map_coverage'].value).toBeNull();

    await importText(
      JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [138.6, -34.9] }, properties: {} })
    );
    expect(fixture.nativeElement.textContent).not.toContain('Entered text does not contain any supported map features');
    expect(formComponent.form?.controls['map_coverage'].value.features).toHaveSize(1);
  });

  it('hides import controls in view mode', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: false } as any);
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
  });

  it('caps saved feature fitting in view mode', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: {},
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: false } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    fakeView.fit.calls.reset();
    (mapComponent as any).pendingFitSize = undefined;
    (mapComponent as any).pendingFitStableSince = 0;
    (mapComponent as any).vectorLayerFitPending = true;
    (mapComponent as any).pendingFitRetryCount = (mapComponent as any).maxPendingFitRetries;
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date());
      (mapComponent as any).runPendingFitPass();
      jasmine.clock().tick(100);
      (mapComponent as any).runPendingFitPass();

      expect(fakeView.fit).toHaveBeenCalledWith([0, 0, 1, 1], { padding: [12, 12, 12, 12], maxZoom: 18 });
    } finally {
      jasmine.clock().uninstall();
      fixture.destroy();
    }
  });

  it('does not initialise or respond to layout changes after destruction', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;

    fixture.destroy();
    (mapComponent as any).initialiseMap();
    (mapComponent as any).handleMapLayoutChange();

    expect((mapComponent as any).map).toBeUndefined();
  });

  it('resets fit stability when the map target changes', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    (mapComponent as any).pendingFitSize = [729, 450];
    (mapComponent as any).pendingFitStableSince = 123;
    spyOn(mapComponent as any, 'invalidateMap');

    (mapComponent as any).handleMapLayoutChange();

    expect((mapComponent as any).pendingFitSize).toBeUndefined();
    expect((mapComponent as any).pendingFitStableSince).toBe(0);
    fixture.destroy();
  });

  it('handles errors when fitting saved layer bounds', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: {},
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: false } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    fakeView.fit.and.throwError('fit failed');

    try {
      expect(() => (mapComponent as any).fitToLayerBounds()).not.toThrow();
      expect((mapComponent as any).fitToLayerBounds()).toBeTrue();
      expect(mapComponent.mapError).toContain('Saved map features could not be displayed.');
    } finally {
      fixture.destroy();
    }
  });

  it('defers collection fitting until the map surface has a size', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    const mapSurface = fixture.nativeElement.querySelector('.rb-map-surface') as HTMLElement;
    Object.defineProperty(mapSurface, 'clientWidth', { configurable: true, value: 0 });
    Object.defineProperty(mapSurface, 'clientHeight', { configurable: true, value: 0 });
    (mapComponent as any).pendingFeatureCollectionFit = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [144.96, -37.81] }, properties: {} }],
    };
    fakeView.fit.calls.reset();

    (mapComponent as any).fitPendingFeatureCollectionBounds();

    expect(fakeView.fit).not.toHaveBeenCalled();

    Object.defineProperty(mapSurface, 'clientWidth', { configurable: true, value: 729 });
    Object.defineProperty(mapSurface, 'clientHeight', { configurable: true, value: 450 });
    (mapComponent as any).pendingFitSize = [729, 450];
    (mapComponent as any).pendingFitStableSince = Date.now() - 100;
    (mapComponent as any).fitPendingFeatureCollectionBounds();

    expect(fakeView.fit).toHaveBeenCalledWith([0, 0, 1, 1], { padding: [24, 24, 24, 24], maxZoom: 18 });
  });

  it('re-arms fitting after a retry budget exhausted during a nonzero resize', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    const mapSurface = fixture.nativeElement.querySelector('.rb-map-surface') as HTMLElement;
    (mapComponent as any).pendingFeatureCollectionFit = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [144.96, -37.81] }, properties: {} }],
    };
    (mapComponent as any).pendingFitRetryCount = (mapComponent as any).maxPendingFitRetries;
    (mapComponent as any).pendingFitSize = [729, 450];
    Object.defineProperty(mapSurface, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(mapSurface, 'clientHeight', { configurable: true, value: 450 });
    fakeView.fit.calls.reset();

    (mapComponent as any).rearmPendingFitRetryForLayoutChange();

    expect((mapComponent as any).pendingFitRetryCount).toBe(0);
    (mapComponent as any).fitPendingFeatureCollectionBounds();
    expect(fakeView.fit).not.toHaveBeenCalled();
    (mapComponent as any).pendingFitStableSince = Date.now() - 100;
    (mapComponent as any).fitPendingFeatureCollectionBounds();

    expect(fakeView.fit).toHaveBeenCalledWith([0, 0, 1, 1], { padding: [24, 24, 24, 24], maxZoom: 18 });
  });

  it('rounds pre-existing coordinates to the configured draw precision', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              coordinatePrecision: 9,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.9600000004, -37.8100000004] },
                    properties: { name: 'Melbourne' },
                  },
                  // Should allow string coordinates.
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: ['145.9352343759', '-22.6251843014'] },
                    properties: {},
                  },
                  // Should only include coordinates that are numbers or non-empty strings.
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [undefined, -22.62] },
                    properties: {},
                  },
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [145.93, null] },
                    properties: {},
                  },
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [145.93, {}] },
                    properties: {},
                  },
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [145.93, true] },
                    properties: {},
                  },
                  {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: ['  \n', -22.62] },
                    properties: {},
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(fakeDraw.addFeatures).toHaveBeenCalledTimes(1);
    expect(fakeDraw.addFeatures).toHaveBeenCalledWith([
      jasmine.objectContaining({
        id: jasmine.stringMatching(uuidV4Pattern),
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [144.96, -37.81] },
        properties: jasmine.objectContaining({ name: 'Melbourne', mode: 'point' }),
      }),
      jasmine.objectContaining({
        id: jasmine.stringMatching(uuidV4Pattern),
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [145.935234376, -22.625184301] },
        properties: jasmine.objectContaining({ mode: 'point' }),
      }),
    ]);
    expect(drawFeatures.length).toBe(2);
    expect(fakeMap.updateSize).toHaveBeenCalled();
    expect(fakeView.fit).toHaveBeenCalledWith([0, 0, 1, 1], { padding: [24, 24, 24, 24], maxZoom: 18 });
  });

  it('shows saved features read-only when edit draw ids cannot be generated', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    id: 'feature-1',
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: { name: 'Melbourne', mode: 'point' },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });

    try {
      const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fakeDraw.addFeatures).not.toHaveBeenCalled();
      expect(fakeGeoJSONReadFeatures).toHaveBeenCalledWith(
        jasmine.objectContaining({
          features: jasmine.arrayContaining([jasmine.objectContaining({ id: 'feature-1' })]),
        }),
        { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' }
      );
      expect(
        (fixture.nativeElement.textContent ?? '').includes('Saved map features cannot be loaded for editing')
      ).toBeTrue();
    } finally {
      if (cryptoDescriptor) {
        Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
      }
    }
  });

  it('initialises draw tooling when a disabled map is enabled after map load', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              disabled: true,
              enableImport: true,
              enabledModes: ['point', 'polygon'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    await fixture.whenStable();
    fixture.detectChanges();
    const disabledModeButtons = Array.from(
      fixture.nativeElement.querySelectorAll('.rb-map-mode-btn')
    ) as HTMLButtonElement[];

    expect(fakeDraw.start).not.toHaveBeenCalled();
    expect(disabledModeButtons.some(button => !button.disabled)).toBeFalse();

    mapComponent.setDisabled(false);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const enabledModeButtons = Array.from(
      fixture.nativeElement.querySelectorAll('.rb-map-mode-btn')
    ) as HTMLButtonElement[];

    expect(fakeDraw.start).toHaveBeenCalled();
    expect(enabledModeButtons.length).toBeGreaterThan(0);
    expect(enabledModeButtons.every(button => !button.disabled)).toBeTrue();

    const polygonButton = enabledModeButtons.find(button => getButtonLabel(button) === 'Polygon') as HTMLButtonElement;
    polygonButton.click();
    fixture.detectChanges();

    expect(fakeDraw.setMode).toHaveBeenCalledWith('polygon');
    expect(mapComponent.activeMode).toBe('polygon');
  });

  it('adds select/delete tooling and deletes selected draw features', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const drawReady = new Promise<void>(resolve => fakeDraw.start.and.callFake(() => resolve()));
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['point', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    id: 'feature-1',
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: { name: 'Melbourne', mode: 'point' },
                  },
                  {
                    id: 'feature-2',
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [153.02, -27.47] },
                    properties: { name: 'Brisbane', mode: 'point' },
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    await drawReady;
    await fixture.whenStable();
    fixture.detectChanges();

    const modeButtons = getToolbarButtons(fixture);
    const modeButtonLabels = modeButtons.map(getButtonLabel);
    expect(modeButtonLabels).toContain('Point');
    expect(modeButtonLabels).toContain('Select/Edit');

    // Delete button stays hidden until a feature is selected.
    expect(fixture.nativeElement.querySelector('.rb-map-delete-btn')).toBeNull();
    const selectButton = modeButtons.find(button => getButtonLabel(button) === 'Select/Edit') as HTMLButtonElement;
    selectButton.click();
    fixture.detectChanges();

    const selectedFeatureId = (drawFeatures[0] as any).id;
    const remainingFeatureId = (drawFeatures[1] as any).id;
    expect(selectedFeatureId).toMatch(uuidV4Pattern);
    expect(remainingFeatureId).toMatch(uuidV4Pattern);
    drawListeners['select']?.forEach(listener => listener(selectedFeatureId));
    await fixture.whenStable();
    const deleteButton = fixture.nativeElement.querySelector('.rb-map-delete-btn') as HTMLButtonElement;
    expect(deleteButton).not.toBeNull();
    expect(deleteButton.disabled).toBeFalse();
    drawListeners['deselect']?.forEach(listener => listener(selectedFeatureId));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rb-map-delete-btn')).toBeNull();
    drawListeners['select']?.forEach(listener => listener(selectedFeatureId));
    await fixture.whenStable();
    fixture.detectChanges();
    const setValueSpy = spyOn(mapComponent.formControl, 'setValue').and.callThrough();

    (fixture.nativeElement.querySelector('.rb-map-delete-btn') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(fakeDraw.removeFeatures).toHaveBeenCalledOnceWith([selectedFeatureId]);
    expect(setValueSpy).toHaveBeenCalledTimes(1);
    expect(fakeDraw.setMode).toHaveBeenCalledWith('select');
    expect(mapComponent.activeMode).toBe('select');
    expect(mapComponent.selectedFeatureIds.size).toBe(0);
    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect((modelValue?.features ?? []).map((feature: any) => feature.id)).toEqual([remainingFeatureId]);
  });

  it('updates the form when TerraDraw emits an array snapshot', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(mapFormConfig({ enabledModes: ['point'] }), {
      editMode: true,
    } as any);
    await fixture.whenStable();
    const feature = {
      id: '123e4567-e89b-42d3-a456-426614174000',
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [138.6, -34.9] },
      properties: { mode: 'point' },
    };
    fakeDraw.getSnapshot.and.returnValue([feature]);

    drawListeners['change']?.forEach(listener => listener({}));

    expect(formComponent.form?.controls['map_coverage'].value.features).toEqual([feature]);
    expect(formComponent.form?.controls['map_coverage'].dirty).toBeTrue();
  });

  it('clears all map features after confirmation', async () => {
    const confirmationDialogService = TestBed.inject(ConfirmationDialogService);
    const confirmSpy = spyOn(confirmationDialogService, 'confirm').and.resolveTo(true);
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['point', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              value: {
                type: 'FeatureCollection',
                features: [
                  {
                    id: 'feature-1',
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [144.96, -37.81] },
                    properties: { name: 'Melbourne', mode: 'point' },
                  },
                ],
              },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    const clearButton = fixture.nativeElement.querySelector('.rb-map-clear-btn') as HTMLButtonElement;
    expect(clearButton).not.toBeNull();
    clearButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(confirmSpy).toHaveBeenCalledWith({
      title: 'Clear map features',
      message: 'Clear all map features?',
      confirmLabel: 'Clear All',
      cancelLabel: 'Cancel',
      confirmButtonClass: 'btn btn-danger',
    });
    expect(fakeDraw.clear).toHaveBeenCalled();
    const modelValue = (formComponent as any).form.value?.map_coverage;
    expect(modelValue).toEqual({ type: 'FeatureCollection', features: [] });
    expect(fixture.nativeElement.querySelector('.rb-map-clear-btn')).toBeNull();
  });

  it('hides the select button until the map has features', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['point', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;
    await fixture.whenStable();
    fixture.detectChanges();

    const initialModeButtons = getToolbarButtons(fixture);
    expect(initialModeButtons.map(getButtonLabel)).toEqual(['Point']);
    expect(fixture.nativeElement.querySelector('.rb-map-delete-btn')).toBeNull();

    mapComponent.formControl.setValue({
      type: 'FeatureCollection',
      features: [
        {
          id: 'feature-1',
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [144.96, -37.81] },
          properties: { name: 'Melbourne', mode: 'point' },
        },
      ],
    });
    fixture.detectChanges();

    expect(getToolbarButtons(fixture).map(getButtonLabel)).toContain('Select/Edit');
  });

  it('configures select mode so drawn rectangles can be manually selected', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['rectangle', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: true } as any);

    expect(fakeSelectModeOptions.length).toBeGreaterThan(0);
    expect(fakeSelectModeOptions[0]).toEqual(
      jasmine.objectContaining({
        allowManualDeselection: true,
        allowManualSelection: true,
        pointerDistance: 30,
        flags: jasmine.objectContaining({
          rectangle: jasmine.objectContaining({
            feature: jasmine.objectContaining({
              draggable: true,
              coordinates: jasmine.objectContaining({
                draggable: true,
                midpoints: jasmine.objectContaining({ draggable: true }),
                deletable: true,
              }),
            }),
          }),
        }),
      })
    );
  });

  it('includes circle draw mode in default draw tooling', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    const modeButtonText = getToolbarButtons(fixture).map(getButtonLabel);
    const circleMode = fakeModeInstances.find(mode => mode.modeName === 'circle');

    expect(modeButtonText).toContain('Circle');
    expect(circleMode).toEqual(
      jasmine.objectContaining({
        modeName: 'circle',
        options: { drawInteraction: 'click-drag' },
      })
    );
  });

  it('disables map interactions while click-drag shape modes are active', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['rectangle', 'circle', 'point', 'select'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { formComponent } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    const mapComponent = formComponent.getComponentDefByName('map_coverage')?.component as MapComponent;

    // No tool is selected by default, so map interactions stay enabled for panning.
    expect(fakeMapInteractions[0].setActive).not.toHaveBeenCalled();
    expect(fakeMapInteractions[1].setActive).not.toHaveBeenCalled();

    mapComponent.setDrawMode('rectangle');
    expect(fakeMapInteractions[0].setActive).toHaveBeenCalledWith(false);
    expect(fakeMapInteractions[1].setActive).toHaveBeenCalledWith(false);

    mapComponent.setDrawMode('point');
    expect(fakeMapInteractions[0].setActive).toHaveBeenCalledWith(true);
    expect(fakeMapInteractions[1].setActive).toHaveBeenCalledWith(false);

    mapComponent.setDrawMode('circle');
    expect(fakeMapInteractions[0].setActive).toHaveBeenCalledWith(false);
    expect(fakeMapInteractions[1].setActive).toHaveBeenCalledWith(false);

    mapComponent.setDrawMode('circle');
    expect(fakeDraw.setMode).toHaveBeenCalledWith('static');
    expect(mapComponent.activeMode).toBeUndefined();
    expect(fakeMapInteractions[0].setActive).toHaveBeenCalledWith(true);
    expect(fakeMapInteractions[1].setActive).toHaveBeenCalledWith(false);
  });

  it('does not add select/delete tooling when select mode is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
              enabledModes: ['point'],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    const modeButtonText = getToolbarButtons(fixture).map(getButtonLabel);
    expect(modeButtonText).toEqual(['Point']);
    expect(fixture.nativeElement.querySelector('.rb-map-delete-btn')).toBeNull();
    expect(fakeSelectModeOptions.length).toBe(0);
  });

  it('waits for the OpenLayers canvas before initialising draw tooling', async () => {
    fakeMapCreatesCanvas = false;
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fakeAdapterCtor).not.toHaveBeenCalled();
    expect(fakeDraw.start).not.toHaveBeenCalled();

    expect(fakeMapTarget).toBeDefined();
    const viewport = document.createElement('div');
    viewport.className = 'ol-viewport';
    viewport.appendChild(document.createElement('canvas'));
    fakeMapTarget!.appendChild(viewport);

    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    fixture.detectChanges();

    expect(fakeAdapterCtor).toHaveBeenCalled();
    expect(fakeAdapterCtor).toHaveBeenCalledWith(
      jasmine.objectContaining({
        coordinatePrecision: 15,
      })
    );
    expect(fakeDraw.start).toHaveBeenCalled();
  });

  it('initialises draw tooling when renderSync creates the OpenLayers canvas', async () => {
    fakeMapCreatesCanvas = false;
    fakeMapCreatesCanvasOnRenderSync = true;
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              enableImport: true,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fakeRenderSync).toHaveBeenCalled();
    expect(fakeMapTarget?.querySelector('canvas')).not.toBeNull();
    expect(fakeAdapterCtor).toHaveBeenCalled();
    expect(fakeDraw.start).toHaveBeenCalled();
  });

  it('initialises draw tooling when renderSync fails and the canvas appears later', async () => {
    fakeMapCreatesCanvas = false;
    fakeRenderSync.and.throwError('render failed');
    spyOn(console, 'warn');

    const { fixture } = await createFormAndWaitForReady(mapFormConfig({ enableImport: true }), {
      editMode: true,
    } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fakeAdapterCtor).not.toHaveBeenCalled();
    expect(fakeMapTarget).toBeDefined();
    appendOpenLayersCanvas(fakeMapTarget);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    fixture.detectChanges();

    expect(fakeAdapterCtor).toHaveBeenCalled();
    expect(fakeDraw.start).toHaveBeenCalled();
  });

  it('uses configured coordinate precision for draw tooling', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              coordinatePrecision: 12,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: true } as any);

    expect(fakeAdapterCtor).toHaveBeenCalledWith(
      jasmine.objectContaining({
        coordinatePrecision: 12,
      })
    );
  });

  it('creates map with fromLonLat for configured center', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              center: [-27.47, 153.02],
              zoom: 10,
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: false } as any);
    expect(fakeFromLonLat).toHaveBeenCalledWith([153.02, -27.47]);
  });

  it('calls draw.stop and map.setTarget on destroy', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {},
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig, { editMode: true } as any);
    await fixture.whenStable();
    fixture.detectChanges();

    fixture.destroy();

    expect(fakeDraw.stop).toHaveBeenCalled();
    expect(fakeMap.setTarget).toHaveBeenCalledWith(undefined);
  });

  it('expands {s} in tile URL to multiple urls', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              tileLayers: [
                {
                  name: 'Custom',
                  url: 'https://{s}.tile.example.com/{z}/{x}/{y}.png',
                  options: { subdomains: ['x', 'y', 'z'] },
                },
              ],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: false } as any);

    expect(fakeFromLonLat).toHaveBeenCalled();
    expect(fakeXYZInstances.length).toBe(1);
    const xyzInstance = fakeXYZInstances[0];
    expect(xyzInstance.urls).toEqual([
      'https://x.tile.example.com/{z}/{x}/{y}.png',
      'https://y.tile.example.com/{z}/{x}/{y}.png',
      'https://z.tile.example.com/{z}/{x}/{y}.png',
    ]);
  });

  it('expands legacy string subdomains in tile URL', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              tileLayers: [
                {
                  name: 'Legacy',
                  url: 'https://{s}.tile.example.com/{z}/{x}/{y}.png',
                  options: { subdomains: 'abc' },
                },
              ],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: false } as any);

    expect(fakeXYZInstances.length).toBe(1);
    expect(fakeXYZInstances[0].urls).toEqual([
      'https://a.tile.example.com/{z}/{x}/{y}.png',
      'https://b.tile.example.com/{z}/{x}/{y}.png',
      'https://c.tile.example.com/{z}/{x}/{y}.png',
    ]);
  });

  it('falls back to default tile subdomains when configured subdomains are empty', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'map_coverage',
          component: {
            class: 'MapComponent',
            config: {
              tileLayers: [
                {
                  name: 'Empty',
                  url: 'https://{s}.tile.example.com/{z}/{x}/{y}.png',
                  options: { subdomains: '' },
                },
              ],
            },
          },
          model: {
            class: 'MapModel',
            config: {
              defaultValue: { type: 'FeatureCollection', features: [] },
            },
          },
        },
      ],
    };

    await createFormAndWaitForReady(formConfig, { editMode: false } as any);

    expect(fakeXYZInstances.length).toBe(1);
    expect(fakeXYZInstances[0].urls).toEqual([
      'https://a.tile.example.com/{z}/{x}/{y}.png',
      'https://b.tile.example.com/{z}/{x}/{y}.png',
      'https://c.tile.example.com/{z}/{x}/{y}.png',
    ]);
  });

  it('passes tile source options and a single subdomain to OpenLayers', async () => {
    await createFormAndWaitForReady(
      mapFormConfig({
        tileLayers: [
          {
            name: 'Institutional tiles',
            url: 'https://{s}.tiles.example.test/{z}/{x}/{y}.png',
            options: {
              subdomains: ['maps'],
              attribution: 'Institutional map',
              minZoom: 2,
              maxZoom: 16,
              crossOrigin: 'anonymous',
              wrapX: false,
              tileSize: 512,
            },
          },
        ],
      }),
      { editMode: false } as any
    );

    expect(fakeXYZInstances[0]).toEqual(
      jasmine.objectContaining({
        url: 'https://maps.tiles.example.test/{z}/{x}/{y}.png',
        attributions: ['Institutional map'],
        minZoom: 2,
        maxZoom: 16,
        crossOrigin: 'anonymous',
        wrapX: false,
        tileSize: 512,
      })
    );
  });
});
