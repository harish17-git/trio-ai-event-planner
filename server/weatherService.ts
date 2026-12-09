export interface WeatherLookupResponse {
  available: boolean;
  locationMatched?: string;
  requestedLocation?: string;
  forecastDate?: string;
  weatherCode?: number;
  conditionLabel?: string;
  summary?: string;
  tempMinC?: number;
  tempMaxC?: number;
  precipitationProbability?: number;
  precipitationMm?: number;
  windMaxKmh?: number;
  reason?: string;
  checkedAt: string;
}

const WMO_WEATHER_LABELS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Foggy',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail',
  99: 'Heavy thunderstorm with hail',
};

function sanitizeLocationQuery(location: string): string {
  // Extract primary city/place name before dashes or venue suffixes (e.g. "Austin, TX — Westridge Quad" -> "Austin, TX")
  const primary = location.split(/[—–|]/)[0].trim();
  // Open-Meteo geocoding works cleanly with city name (sometimes stripping US state suffix helps if full fails)
  return primary;
}

export async function lookupOutdoorWeather(
  location: string,
  eventDate: string
): Promise<WeatherLookupResponse> {
  const checkedAt = new Date().toISOString();

  if (!location.trim() || !eventDate.trim()) {
    return {
      available: false,
      reason: 'Both venue location and event date are required to check weather.',
      checkedAt,
    };
  }

  // Validate date horizon (Open-Meteo daily forecast covers today through +15 days)
  const targetDate = new Date(`${eventDate}T12:00:00Z`);
  if (Number.isNaN(targetDate.getTime())) {
    return {
      available: false,
      reason: 'Event date format is invalid.',
      checkedAt,
    };
  }

  const now = new Date();
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const diffDays = Math.round((targetDate.getTime() - todayUtc.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0 || diffDays > 15) {
    return {
      available: false,
      reason:
        diffDays > 15
          ? `Live meteorological forecasts are only available up to 15 days ahead (${eventDate} is ${diffDays} days away). Choose a manual weather scenario below instead.`
          : `Event date ${eventDate} is in the past; live forecast lookup is unavailable. You can still select a manual weather scenario.`,
      checkedAt,
    };
  }

  try {
    const rawPrimary = sanitizeLocationQuery(location);
    const searchCandidates = [
      rawPrimary,
      rawPrimary.split(',')[0].trim(),
    ].filter((s, idx, arr) => s.length >= 2 && arr.indexOf(s) === idx);

    let geoResult: {
      name: string;
      admin1?: string;
      country?: string;
      latitude: number;
      longitude: number;
    } | null = null;

    for (const candidate of searchCandidates) {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        candidate
      )}&count=1&language=en&format=json`;
      const geoResp = await fetch(geoUrl, { signal: AbortSignal.timeout(6000) });
      if (!geoResp.ok) continue;
      const geoJson = (await geoResp.json()) as {
        results?: Array<{
          name: string;
          admin1?: string;
          country?: string;
          latitude: number;
          longitude: number;
        }>;
      };
      if (geoJson.results && geoJson.results.length > 0) {
        geoResult = geoJson.results[0];
        break;
      }
    }

    if (!geoResult) {
      return {
        available: false,
        reason: `Could not locate "${rawPrimary}" in Open-Meteo geocoding. Try including a city name (e.g. "Austin, TX") or select a manual weather scenario.`,
        checkedAt,
      };
    }

    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${geoResult.latitude}&longitude=${geoResult.longitude}` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max` +
      `&timezone=auto&start_date=${encodeURIComponent(eventDate)}&end_date=${encodeURIComponent(eventDate)}`;

    const weatherResp = await fetch(forecastUrl, { signal: AbortSignal.timeout(6000) });
    if (!weatherResp.ok) {
      return {
        available: false,
        reason: `Weather forecast service returned HTTP ${weatherResp.status}. Continue without weather or pick a manual scenario.`,
        checkedAt,
      };
    }

    const data = (await weatherResp.json()) as {
      daily?: {
        time?: string[];
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
        precipitation_sum?: number[];
        wind_speed_10m_max?: number[];
      };
    };

    const daily = data.daily;
    if (!daily || !daily.weather_code || daily.weather_code.length === 0) {
      return {
        available: false,
        reason: 'Forecast data was empty for the selected event date. Continuing without a live forecast.',
        checkedAt,
      };
    }

    const returnedDate = daily.time?.[0] || eventDate;
    if (returnedDate !== eventDate) {
      return {
        available: false,
        reason: `Weather service returned data for ${returnedDate} instead of the requested event date ${eventDate}.`,
        checkedAt,
      };
    }

    const code = daily.weather_code[0];
    const condition = WMO_WEATHER_LABELS[code] || 'Variable conditions';
    const tempMinC = Math.round(daily.temperature_2m_min?.[0] ?? 0);
    const tempMaxC = Math.round(daily.temperature_2m_max?.[0] ?? 0);
    const precip = Math.round(daily.precipitation_probability_max?.[0] ?? 0);
    const precipMm = Math.round((daily.precipitation_sum?.[0] ?? 0) * 10) / 10;
    const wind = Math.round(daily.wind_speed_10m_max?.[0] ?? 0);

    const placeParts = [geoResult.name, geoResult.admin1, geoResult.country].filter(Boolean);
    const precipDetail = precipMm > 0 ? `${precip}% rain chance (${precipMm} mm)` : `${precip}% rain chance`;

    return {
      available: true,
      locationMatched: placeParts.join(', '),
      requestedLocation: location.trim(),
      forecastDate: returnedDate,
      weatherCode: code,
      conditionLabel: condition,
      summary: `${condition}, ${tempMinC}°C–${tempMaxC}°C, ${precipDetail}, wind up to ${wind} km/h`,
      tempMinC,
      tempMaxC,
      precipitationProbability: precip,
      precipitationMm: precipMm,
      windMaxKmh: wind,
      checkedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return {
      available: false,
      reason: `Live weather lookup unavailable (${message}). You can safely continue without weather or pick a manual weather scenario.`,
      checkedAt,
    };
  }
}
