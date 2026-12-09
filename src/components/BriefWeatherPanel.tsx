import React, { useCallback, useEffect, useRef } from 'react';
import { CloudSun } from 'lucide-react';
import type { EventBrief, WeatherContext } from '../shared/types.ts';
import { checkOutdoorWeatherApi } from '../api/trioClient.ts';

const MANUAL_WEATHER_SCENARIOS: readonly string[] = [
  'Clear & mild — low rain risk',
  'Hot & sunny — shade & hydration needed',
  'Breezy / overcast — secure stage gear',
  'Chance of light rain — stage cover needed',
  'High rain / storm risk — indoor backup on standby',
];

interface BriefWeatherPanelProps {
  venueSetting: EventBrief['venueSetting'];
  venueLocation: string;
  eventDate: string;
  weather: WeatherContext;
  onWeatherChange: (nextWeather: WeatherContext) => void;
}

/**
 * Optional outdoor weather lookup and manual weather scenario selector.
 * Cancels stale in-flight weather requests via AbortController and prevents duplicate fetches.
 */
export const BriefWeatherPanel: React.FC<BriefWeatherPanelProps> = React.memo(
  ({ venueSetting, venueLocation, eventDate, weather, onWeatherChange }) => {
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
      return () => {
        abortRef.current?.abort();
      };
    }, []);

    const handleToggleWeather = useCallback(
      (enabled: boolean) => {
        if (!enabled) {
          abortRef.current?.abort();
          onWeatherChange({
            enabled: false,
            source: 'none',
            status: 'idle',
          });
          return;
        }
        onWeatherChange({
          ...weather,
          enabled: true,
          status: weather.status === 'loaded' ? 'loaded' : 'idle',
        });
      },
      [weather, onWeatherChange]
    );

    const handleCheckWeatherNow = useCallback(async () => {
      if (venueSetting !== 'outdoor' || weather.status === 'loading') return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      onWeatherChange({
        ...weather,
        enabled: true,
        status: 'loading',
        errorMessage: undefined,
      });

      try {
        const res = await checkOutdoorWeatherApi(
          venueLocation,
          eventDate,
          venueSetting,
          controller.signal
        );
        if (controller.signal.aborted) return;

        if (res.available) {
          onWeatherChange({
            enabled: true,
            source: 'live_forecast',
            status: 'loaded',
            locationMatched: res.locationMatched,
            requestedLocation: res.requestedLocation ?? venueLocation.trim(),
            forecastDate: res.forecastDate ?? eventDate,
            weatherCode: res.weatherCode,
            conditionLabel: res.conditionLabel,
            summary: res.summary,
            tempMinC: res.tempMinC,
            tempMaxC: res.tempMaxC,
            precipitationProbability: res.precipitationProbability,
            precipitationMm: res.precipitationMm,
            windMaxKmh: res.windMaxKmh,
            manualScenario: undefined,
            checkedAt: res.checkedAt,
          });
        } else {
          onWeatherChange({
            enabled: true,
            source: weather.manualScenario ? 'manual' : 'none',
            status: 'unavailable',
            errorMessage: res.reason || 'Weather forecast unavailable.',
            manualScenario: weather.manualScenario,
            checkedAt: res.checkedAt,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        onWeatherChange({
          enabled: true,
          source: weather.manualScenario ? 'manual' : 'none',
          status: 'unavailable',
          errorMessage:
            'Weather service unreachable. Pick a manual scenario below or continue without weather.',
        });
      }
    }, [venueSetting, venueLocation, eventDate, weather, onWeatherChange]);

    if (venueSetting !== 'outdoor') {
      return null;
    }

    const isForecastStaleForInput =
      (Boolean(weather.forecastDate) && weather.forecastDate !== eventDate) ||
      (Boolean(weather.requestedLocation) &&
        weather.requestedLocation?.trim().toLowerCase() !== venueLocation.trim().toLowerCase());

    return (
      <div className="pt-4 border-t border-[#E6E1D9] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={weather.enabled}
              onChange={(e) => handleToggleWeather(e.target.checked)}
              className="w-4 h-4 accent-[#7A1F2B] rounded"
            />
            <span className="text-sm font-medium text-[#1C1917] inline-flex items-center gap-1.5">
              <CloudSun className="w-4 h-4 text-[#855D00]" />
              Outdoor weather check (optional)
            </span>
          </label>

          {weather.enabled && (
            <button
              type="button"
              onClick={handleCheckWeatherNow}
              disabled={
                weather.status === 'loading' || !venueLocation.trim() || !eventDate.trim()
              }
              className="px-3.5 py-1.5 text-xs font-medium text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {weather.status === 'loading' ? 'Checking...' : 'Fetch live forecast'}
            </button>
          )}
        </div>

        {weather.enabled && (
          <div className="bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg p-3.5 space-y-2.5 text-xs">
            {weather.status === 'idle' && (
              <p className="text-[#665E57]">
                Fetch Open-Meteo data for{' '}
                <span className="font-medium text-[#1C1917]">{venueLocation || 'location'}</span> (
                {eventDate || 'date'}), or choose a manual scenario.
              </p>
            )}

            {weather.status === 'loaded' &&
              weather.source === 'live_forecast' &&
              weather.summary && (
                <div className="space-y-1">
                  <p className="font-semibold text-[#1C1917]">
                    {weather.locationMatched} ({weather.forecastDate ?? eventDate}) ·{' '}
                    <span className="font-mono font-normal tabular-nums">{weather.summary}</span>
                  </p>
                  {isForecastStaleForInput ? (
                    <p className="text-[#7A1F2B] font-medium">
                      Location or date changed — click <strong>Fetch live forecast</strong> to
                      refresh.
                    </p>
                  ) : (
                    <p className="text-[#665E57]">
                      Open-Meteo daily forecast will be applied to your plan.
                    </p>
                  )}
                </div>
              )}

            {weather.source === 'manual' && weather.manualScenario && (
              <p className="text-[#855D00] font-medium">
                Manual scenario (not live):{' '}
                <span className="text-[#1C1917] font-normal">{weather.manualScenario}</span>
              </p>
            )}

            {weather.status === 'unavailable' && weather.source !== 'manual' && (
              <p className="text-[#7A1F2B] font-medium">Unavailable: {weather.errorMessage}</p>
            )}

            <div className="pt-0.5">
              <label
                htmlFor="manualWeather"
                className="block text-xs font-medium text-[#1C1917] mb-1"
              >
                Manual scenario (optional)
              </label>
              <select
                id="manualWeather"
                value={weather.manualScenario ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  onWeatherChange({
                    ...weather,
                    enabled: true,
                    source: val ? 'manual' : weather.summary ? 'live_forecast' : 'none',
                    status: val ? 'manual' : weather.summary ? 'loaded' : 'idle',
                    manualScenario: val || undefined,
                  });
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
              >
                <option value="">None (use live forecast or skip weather)</option>
                {MANUAL_WEATHER_SCENARIOS.map((sc) => (
                  <option key={sc} value={sc}>
                    {sc}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>
    );
  }
);

BriefWeatherPanel.displayName = 'BriefWeatherPanel';
