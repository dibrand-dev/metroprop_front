'use client';

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { APIProvider, Map, InfoWindow, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { useQuery } from '@tanstack/react-query';
import { MarkerClusterer } from '@googlemaps/markerclusterer';
import { CreateProperty } from '@/types/propiedad';
import type { MapDataItem } from '@/types/property-api';
import './ResultsMap.scss';
import { API_BASE_URL, getPropertyDetailPath } from '@/utils/utils';
import PropertyCard from '@/components/PropertyCard/PropertyCard';
import { apiFetch } from '@/lib/apiFetch';
import Link from 'next/link';

import { useLocations } from '@/lib/locations';

interface Bounds {
  northEastLat: number;
  northEastLng: number;
  southWestLat: number;
  southWestLng: number;
}

interface ResultsMapProps {
  properties: CreateProperty[];
  mapData: MapDataItem[];
  initialLocationQuery?: string;
  initialBounds?: Bounds | null;
  polygonParam?: string;
}

function parsePolygonParam(polygonStr?: string): google.maps.LatLngLiteral[] {
  if (!polygonStr) return [];
  const points: google.maps.LatLngLiteral[] = [];
  const regex = /LatLng\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(polygonStr)) !== null) {
    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);
    if (!isNaN(lat) && !isNaN(lng)) {
      points.push({ lat, lng });
    }
  }
  return points;
}

const DEFAULT_CENTER = { lat: -34.6037, lng: -58.3816 }; // Buenos Aires
const DEFAULT_ZOOM = 13;

interface MapBehaviorProps {
  initialLocationQuery?: string;
  initialBounds?: Bounds | null;
  skipInitialGeocode?: boolean;
  onMapReady?: (map: google.maps.Map) => void;
}

function logViewportCorners(map: google.maps.Map) {
  const bounds = map.getBounds();
  if (!bounds) return;

  const northEast = bounds.getNorthEast();
  const southWest = bounds.getSouthWest();

  const corners = {
    northWest: { lat: northEast.lat(), lng: southWest.lng() },
    northEast: { lat: northEast.lat(), lng: northEast.lng() },
    southWest: { lat: southWest.lat(), lng: southWest.lng() },
    southEast: { lat: southWest.lat(), lng: northEast.lng() },
  };

}

function MapBehavior({ initialLocationQuery, initialBounds, skipInitialGeocode, onMapReady }: MapBehaviorProps) {
  const map = useMap();
  const geocodingLib = useMapsLibrary('geocoding');
  const geocoder = useRef<google.maps.Geocoder | null>(null);
  const hasFittedBoundsRef = useRef(!initialBounds); // true means "skip fitting" — only fit if bounds were present on mount
  const skipFirstGeocodeRef = useRef(!!skipInitialGeocode);

  useEffect(() => {
    if (!map) return;
    onMapReady?.(map);
  }, [map, onMapReady]);

  // Fit map to bounding box only once on initial load
  useEffect(() => {
    if (!map || !initialBounds || hasFittedBoundsRef.current) return;
    hasFittedBoundsRef.current = true;
    map.fitBounds({
      north: initialBounds.northEastLat,
      east: initialBounds.northEastLng,
      south: initialBounds.southWestLat,
      west: initialBounds.southWestLng,
    });
  }, [map, initialBounds]);

  useEffect(() => {
    if (geocodingLib && !geocoder.current) {
      geocoder.current = new geocodingLib.Geocoder();
    }
  }, [geocodingLib]);

  useEffect(() => {
    if (!map || !geocoder.current || !initialLocationQuery?.trim() || initialBounds) return;
    if (skipFirstGeocodeRef.current) {
      skipFirstGeocodeRef.current = false;
      return;
    }

    const rawQuery = initialLocationQuery.trim();
    const query = /argentina/i.test(rawQuery) ? rawQuery : `${rawQuery}, Argentina`;

    geocoder.current.geocode({
      address: query,
      componentRestrictions: { country: 'AR' },
      region: 'ar',
    }, (results, status) => {
      if (status === 'OK' && results?.[0]?.geometry?.location) {
        const location = results[0].geometry.location;
        map.panTo({ lat: location.lat(), lng: location.lng() });
        map.setZoom(DEFAULT_ZOOM);

        // Wait for map movement to settle, then print the final viewport corners once.
        google.maps.event.addListenerOnce(map, 'idle', () => {
          logViewportCorners(map);
        });
      }
    });
  }, [map, initialLocationQuery, geocodingLib, initialBounds]);

  return null;
}

// ─── Clustered Markers ───────────────────────────────────────────────────────

interface ClusteredMarkersProps {
  mapData: MapDataItem[];
  selectedId: number | null;
  onMarkerClick: (id: number) => void;
}

function ClusteredMarkers({ mapData, selectedId, onMarkerClick }: ClusteredMarkersProps) {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');
  const markersRef = useRef<Record<number, google.maps.marker.AdvancedMarkerElement>>({});
  const prevSelectedRef = useRef<number | null>(null);

  // Create / recreate clusterer and all markers whenever map or data changes
  useEffect(() => {
    if (!map || !markerLib) return;

    const clusterer = new MarkerClusterer({
      map,
      renderer: {
        render: ({ count, position }) => {
          const div = document.createElement('div');
          div.style.cssText = [
            'width:40px', 'height:40px', 'border-radius:50%',
            'background:#006aff', 'color:#fff',
            'display:flex', 'align-items:center', 'justify-content:center',
            'font-size:13px', 'font-weight:600', 'cursor:pointer',
            'border:2px solid rgba(255,255,255,0.7)',
            'box-shadow:0 2px 8px rgba(0,0,0,0.4)',
          ].join(';');
          div.textContent = String(count);
          return new markerLib.AdvancedMarkerElement({ position, content: div });
        },
      },
      onClusterClick: (_e, cluster) => {
        if (cluster.bounds) map.fitBounds(cluster.bounds, 80);
      },
    });

    const markers: google.maps.marker.AdvancedMarkerElement[] = [];
    const newMarkersById: Record<number, google.maps.marker.AdvancedMarkerElement> = {};

    mapData.forEach(item => {
      const dot = document.createElement('div');
      dot.style.cssText = [
        'width:24px', 'height:24px', 'border-radius:50%',
        `background:${selectedId === item.id ? '#020D4B' : '#006aff'}`,
        'cursor:pointer',
      ].join(';');
      const marker = new markerLib.AdvancedMarkerElement({
        position: { lat: item.lat, lng: item.lng },
        content: dot,
      });
      marker.addListener('click', () => onMarkerClick(item.id));
      newMarkersById[item.id] = marker;
      markers.push(marker);
    });

    clusterer.addMarkers(markers);
    markersRef.current = newMarkersById;
    prevSelectedRef.current = selectedId;

    return () => {
      clusterer.clearMarkers();
      clusterer.setMap(null);
      markers.forEach(m => { m.map = null; });
      markersRef.current = {};
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, markerLib, mapData, onMarkerClick]);

  // Update only the dot color when selection changes (no full re-render)
  useEffect(() => {
    const prev = prevSelectedRef.current;
    if (prev !== null && markersRef.current[prev]) {
      (markersRef.current[prev].content as HTMLDivElement).style.backgroundColor = '#020D4B';
    }
    if (selectedId !== null && markersRef.current[selectedId]) {
      (markersRef.current[selectedId].content as HTMLDivElement).style.backgroundColor = '#0041D9';
    }
    prevSelectedRef.current = selectedId;
  }, [selectedId]);

  return null;
}

export default function ResultsMap({ properties, mapData, initialLocationQuery, initialBounds, polygonParam = '' }: ResultsMapProps) {
  const { data: locations = [] } = useLocations();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const [isMapReady, setIsMapReady] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawnPolygon, setDrawnPolygon] = useState<google.maps.Polygon | null>(null);
  const drawnPolygonRef = useRef<google.maps.Polygon | null>(null);
  const activePolygonParamRef = useRef<string>('');
  const drawingPoints = useRef<google.maps.LatLngLiteral[]>([]);
  const drawingOverlay = useRef<google.maps.Polyline | null>(null);
  const projectionOverlayRef = useRef<google.maps.OverlayView | null>(null);
  const drawSurfaceRef = useRef<HTMLDivElement | null>(null);
  const isPointerDownRef = useRef(false);

  // Keep the drawn polygon overlay synced with URL polygonParam (handles search reset, reload, back/forward)
  useEffect(() => {
    const map = mapRef.current;
    if (!isMapReady || !map) return;

    if (!polygonParam) {
      if (drawnPolygonRef.current) {
        drawnPolygonRef.current.setMap(null);
        drawnPolygonRef.current = null;
        setDrawnPolygon(null);
      }
      activePolygonParamRef.current = '';
      return;
    }

    if (polygonParam === activePolygonParamRef.current && drawnPolygonRef.current) {
      return;
    }

    const points = parsePolygonParam(polygonParam);
    if (points.length < 3) return;

    if (drawnPolygonRef.current) {
      drawnPolygonRef.current.setMap(null);
    }

    const polygon = new google.maps.Polygon({
      paths: points,
      strokeColor: '#006aff',
      strokeOpacity: 0.8,
      strokeWeight: 2,
      fillColor: '#006aff',
      fillOpacity: 0.15,
      map,
    });
    drawnPolygonRef.current = polygon;
    activePolygonParamRef.current = polygonParam;
    setDrawnPolygon(polygon);

    const bounds = new google.maps.LatLngBounds();
    points.forEach((pt) => bounds.extend(pt));
    map.fitBounds(bounds);
  }, [polygonParam, isMapReady]);

  const propertiesById = useMemo(() => {
    const acc: Record<number, CreateProperty> = {};
    for (const p of properties) {
      if (p.id != null) acc[p.id] = p;
    }
    return acc;
  }, [properties]);

  const center = useMemo(() => {
    if (mapData.length === 0) return DEFAULT_CENTER;
    const avgLat = mapData.reduce((s, p) => s + p.lat, 0) / mapData.length;
    const avgLng = mapData.reduce((s, p) => s + p.lng, 0) / mapData.length;
    return { lat: avgLat, lng: avgLng };
  }, [mapData]);

  const selectedInProperties = selectedId !== null ? (propertiesById[selectedId] ?? null) : null;
  const needsFetch = selectedId !== null && selectedInProperties === null;

  const { data: fetchedProperty, isLoading: isFetchingProperty } = useQuery<CreateProperty>({
    queryKey: ['property', selectedId],
    queryFn: async () => apiFetch<CreateProperty>(`${API_BASE_URL}/properties/${selectedId}?format=card`),
    enabled: needsFetch,
    staleTime: 60_000,
  });

  const selectedProperty = selectedInProperties ?? (needsFetch ? (fetchedProperty ?? null) : null);

  const handleMarkerClick = useCallback((id: number) => {
    setSelectedId(prev => (prev === id ? null : id));
  }, []);

  const handleSearchInThisArea = useCallback(() => {
    if (!mapRef.current) return;
    const bounds = mapRef.current.getBounds();
    if (!bounds) return;

    // Clear drawn polygon if present
    if (drawnPolygonRef.current) {
      drawnPolygonRef.current.setMap(null);
      drawnPolygonRef.current = null;
      setDrawnPolygon(null);
    }
    activePolygonParamRef.current = '';

    const northEast = bounds.getNorthEast();
    const southWest = bounds.getSouthWest();

    const params = new URLSearchParams(window.location.search);
    // Clear text-based location search — bbox takes over as the spatial filter
    params.delete('q');
    params.delete('location_id');
    params.delete('polygon');
    params.set('northEastLat', String(northEast.lat()));
    params.set('northEastLng', String(northEast.lng()));
    params.set('southWestLat', String(southWest.lat()));
    params.set('southWestLng', String(southWest.lng()));
    params.set('page', '1');

    const nextSearch = params.toString();
    window.history.replaceState(window.history.state, '', `/results?${nextSearch}`);
    window.dispatchEvent(
      new CustomEvent('results:filters-changed', { detail: { search: nextSearch } })
    );
  }, []);

  const startDrawing = useCallback(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;

    // Clean up any existing polygon
    if (drawnPolygonRef.current) {
      drawnPolygonRef.current.setMap(null);
      drawnPolygonRef.current = null;
      setDrawnPolygon(null);
    }
    activePolygonParamRef.current = '';

    setSelectedId(null);
    drawingPoints.current = [];
    isPointerDownRef.current = false;

    // Disable all map gestures so touch/drag won't pan or zoom the map while drawing
    map.setOptions({ draggable: false, scrollwheel: false, gestureHandling: 'none' });

    // Create a polyline to show drawing in progress
    const polyline = new google.maps.Polyline({
      map,
      strokeColor: '#006aff',
      strokeOpacity: 0.8,
      strokeWeight: 2,
    });
    drawingOverlay.current = polyline;

    setIsDrawing(true);
  }, []);

  // Convert a client (screen) coordinate to a map LatLng using the overlay projection
  const clientToLatLng = useCallback((clientX: number, clientY: number): google.maps.LatLng | null => {
    const overlay = projectionOverlayRef.current;
    const surface = drawSurfaceRef.current;
    if (!overlay || !surface) return null;
    const projection = overlay.getProjection();
    if (!projection) return null;
    const rect = surface.getBoundingClientRect();
    const point = new google.maps.Point(clientX - rect.left, clientY - rect.top);
    return projection.fromContainerPixelToLatLng(point);
  }, []);

  const finishDrawing = useCallback(() => {
    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;

    const map = mapRef.current;

    // Remove in-progress polyline
    if (drawingOverlay.current) {
      drawingOverlay.current.setMap(null);
      drawingOverlay.current = null;
    }

    // Re-enable map interaction
    map?.setOptions({ draggable: true, scrollwheel: true, gestureHandling: 'greedy' });
    setIsDrawing(false);

    if (!map || drawingPoints.current.length < 3) return;

    // Create a filled polygon
    const polygon = new google.maps.Polygon({
      paths: drawingPoints.current,
      strokeColor: '#006aff',
      strokeOpacity: 0.8,
      strokeWeight: 2,
      fillColor: '#006aff',
      fillOpacity: 0.15,
      map,
    });
    const nextPolygonParam = drawingPoints.current
      .map(pt => `LatLng(${pt.lat.toFixed(4)},${pt.lng.toFixed(4)})`)
      .join(',');
    drawnPolygonRef.current = polygon;
    activePolygonParamRef.current = nextPolygonParam;
    setDrawnPolygon(polygon);

    const params = new URLSearchParams(window.location.search);
    // Clear previous bbox bounds if any so polygon takes over as the spatial filter
    params.delete('northEastLat');
    params.delete('northEastLng');
    params.delete('southWestLat');
    params.delete('southWestLng');
    params.set('page', '1');
    params.set('polygon', nextPolygonParam);

    const nextSearch = params.toString();
    window.history.replaceState(window.history.state, '', `/results?${nextSearch}`);
    window.dispatchEvent(
      new CustomEvent('results:filters-changed', { detail: { search: nextSearch } })
    );
  }, []);

  const handleDrawPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return;
    e.preventDefault();
    drawSurfaceRef.current?.setPointerCapture(e.pointerId);
    const ll = clientToLatLng(e.clientX, e.clientY);
    if (!ll) return;
    isPointerDownRef.current = true;
    drawingPoints.current = [{ lat: ll.lat(), lng: ll.lng() }];
    drawingOverlay.current?.setPath(drawingPoints.current);
  }, [isDrawing, clientToLatLng]);

  const handleDrawPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing || !isPointerDownRef.current) return;
    e.preventDefault();
    const ll = clientToLatLng(e.clientX, e.clientY);
    if (!ll) return;
    drawingPoints.current.push({ lat: ll.lat(), lng: ll.lng() });
    drawingOverlay.current?.setPath(drawingPoints.current);
  }, [isDrawing, clientToLatLng]);

  const handleDrawPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return;
    e.preventDefault();
    if (drawSurfaceRef.current?.hasPointerCapture(e.pointerId)) {
      drawSurfaceRef.current.releasePointerCapture(e.pointerId);
    }
    finishDrawing();
  }, [isDrawing, finishDrawing]);

  const clearDrawnArea = useCallback(() => {
    if (drawnPolygonRef.current) {
      drawnPolygonRef.current.setMap(null);
      drawnPolygonRef.current = null;
      setDrawnPolygon(null);
    }
    activePolygonParamRef.current = '';
    const params = new URLSearchParams(window.location.search);
    params.delete('polygon');
    params.set('page', '1');
    // If there is no location text or location_id to fall back to (e.g. came from "Buscar en esta ubicación"),
    // fall back to current map viewport bounds so results remain active.
    if (!params.get('q')?.trim() && !params.get('location_id')?.trim() && mapRef.current) {
      const bounds = mapRef.current.getBounds();
      if (bounds) {
        const northEast = bounds.getNorthEast();
        const southWest = bounds.getSouthWest();
        params.set('northEastLat', String(northEast.lat()));
        params.set('northEastLng', String(northEast.lng()));
        params.set('southWestLat', String(southWest.lat()));
        params.set('southWestLng', String(southWest.lng()));
      }
    }
    const nextSearch = params.toString();
    window.history.replaceState(window.history.state, '', `/results?${nextSearch}`);
    window.dispatchEvent(
      new CustomEvent('results:filters-changed', { detail: { search: nextSearch } })
    );
  }, []);

  const handleMapReady = useCallback((map: google.maps.Map) => {
    mapRef.current = map;
    setIsMapReady(true);
    if (!projectionOverlayRef.current) {
      const overlay = new google.maps.OverlayView();
      overlay.onAdd = () => {};
      overlay.draw = () => {};
      overlay.onRemove = () => {};
      overlay.setMap(map);
      projectionOverlayRef.current = overlay;
    }
  }, []);

  return (
    <APIProvider apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? ''}>
      <div className="results-map-shell">
        <Map
          defaultCenter={center}
          defaultZoom={DEFAULT_ZOOM}
          mapId="36c9855b62844f229c766850"
          style={{ width: '100%', height: '100%', cursor: isDrawing ? 'crosshair' : '' }}
          gestureHandling="greedy"
          onClick={() => setSelectedId(null)}
        >
          <MapBehavior
            initialLocationQuery={initialLocationQuery}
            initialBounds={initialBounds}
            skipInitialGeocode={!!polygonParam}
            onMapReady={handleMapReady}
          />
          <ClusteredMarkers
            mapData={mapData}
            selectedId={selectedId}
            onMarkerClick={handleMarkerClick}
          />
          {(() => {
            const selectedItem = selectedId !== null ? mapData.find(i => i.id === selectedId) ?? null : null;
            if (!selectedItem) return null;
            return (
              <InfoWindow
                position={{ lat: selectedItem.lat, lng: selectedItem.lng}}
                onCloseClick={() => setSelectedId(null)}
                pixelOffset={[0, -14]}
                style={{ padding: 0, width:  302, height: selectedProperty?.is_development ? 300 : 190, overflow: 'auto' }}
              >
                {isFetchingProperty && !selectedProperty ? (
                  <div style={{ padding: '8px' }}>Cargando...</div>
                ) : selectedProperty ? (() => {
                  const locationLabels = locations.length > 0 ? {
                    neighborhood: selectedProperty.neighborhood_id ? locations.find(l => l.id === selectedProperty.neighborhood_id)?.name : undefined,
                    subLocation: selectedProperty.sub_location_id ? locations.find(l => l.id === selectedProperty.sub_location_id)?.name : undefined,
                    location: selectedProperty.location_id ? locations.find(l => l.id === selectedProperty.location_id)?.name : undefined,
                    state: selectedProperty.state_id ? locations.find(l => l.id === selectedProperty.state_id)?.name : undefined,
                  } : undefined;
                  return <Link prefetch={false}  href={getPropertyDetailPath(selectedProperty, locationLabels)} className='linkToPropertyInfoWindow'>
                    <PropertyCard
                      property={selectedProperty}
                      cardType="gridList"
                      fromMap={true}
                      isHighlighted={!!(selectedProperty.hired_plan_id && selectedProperty.purchased_plan_id)}
                    />
                  </Link>;
                })() : null}
              </InfoWindow>
            );
          })()}
        </Map>
        {isDrawing && (
          <div
            ref={drawSurfaceRef}
            className="results-map-draw-surface"
            onPointerDown={handleDrawPointerDown}
            onPointerMove={handleDrawPointerMove}
            onPointerUp={handleDrawPointerUp}
            onPointerCancel={handleDrawPointerUp}
          />
        )}
        <button
          type="button"
          className="results-map-search-area-btn"
          onClick={handleSearchInThisArea}
        >
          Buscar en esta ubicacion
        </button>

        {drawnPolygon ? (
          <button
            type="button"
            className="results-map-draw-btn results-map-clear-area-btn"
            onClick={clearDrawnArea}
            title="Borrar area dibujada"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
            Borrar dibujo
          </button>
        ) : (
          <button
            type="button"
            className={`results-map-draw-btn ${isDrawing ? 'is-active' : ''}`}
            onClick={startDrawing}
            title="Dibujar area de busqueda"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19l7-7 3 3-7 7-3-3z" />
              <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
              <path d="M2 2l7.586 7.586" />
              <circle cx="11" cy="11" r="2" />
            </svg>
            {isDrawing ? 'Dibujando...' : 'Dibujar area'}
          </button>
        )}
      </div>
    </APIProvider>
  );
}
