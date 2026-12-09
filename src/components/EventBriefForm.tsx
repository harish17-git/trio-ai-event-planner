import React, { useState } from 'react';
import {
  CloudSun,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  AlertCircle,
  RotateCcw,
  FileSpreadsheet,
} from 'lucide-react';
import type {
  BreakItemInput,
  EnergyLevel,
  EventBrief,
  PriorityLevel,
  ProgramItemInput,
  ValidationErrors,
} from '../shared/types.ts';
import {
  formatDuration,
  parseTimeToMinutes,
} from '../shared/calculations.ts';
import { checkOutdoorWeatherApi } from '../api/trioClient.ts';

interface EventBriefFormProps {
  brief: EventBrief;
  errors: ValidationErrors;
  isGenerating: boolean;
  progressLabel?: string;
  onChange: (next: EventBrief) => void;
  onGenerate: () => void;
  onLoadSample: () => void;
  onClearAll: () => void;
}

const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'CAD', 'AUD'];
const EVENT_TYPES = [
  'College Showcase & Symposium',
  'School Annual Day / Cultural Fest',
  'Workshop / Hackathon',
  'Community Town Hall / Mixer',
  'Fundraiser & Awards Night',
  'Sports & Field Day',
  'Club Fair / Student Orientation',
];
const MANUAL_WEATHER_SCENARIOS = [
  'Clear & mild — low rain risk',
  'Hot & sunny — shade & hydration needed',
  'Breezy / overcast — secure stage gear',
  'Chance of light rain — stage cover needed',
  'High rain / storm risk — indoor backup on standby',
];

function createEmptyProgram(): Omit<ProgramItemInput, 'id'> {
  return {
    title: '',
    category: 'Performance / Activity',
    durationMinutes: 30,
    priority: 'high',
    energyLevel: 'medium',
    fixedStartTime: '',
    notes: '',
  };
}

function createEmptyBreak(): Omit<BreakItemInput, 'id'> {
  return {
    title: 'Refreshment Break',
    kind: 'break',
    durationMinutes: 15,
    preferredTime: '',
  };
}

export const EventBriefForm: React.FC<EventBriefFormProps> = ({
  brief,
  errors,
  isGenerating,
  progressLabel,
  onChange,
  onGenerate,
  onLoadSample,
  onClearAll,
}) => {
  const [newProgram, setNewProgram] = useState<Omit<ProgramItemInput, 'id'>>(createEmptyProgram());
  const [programFormError, setProgramFormError] = useState<string | null>(null);
  const [editingProgramId, setEditingProgramId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ProgramItemInput | null>(null);

  const [newBreak, setNewBreak] = useState<Omit<BreakItemInput, 'id'>>(createEmptyBreak());
  const [breakFormError, setBreakFormError] = useState<string | null>(null);

  const startMin = parseTimeToMinutes(brief.startTime);
  const endMin = parseTimeToMinutes(brief.endTime);
  const availableWindow =
    !Number.isNaN(startMin) && !Number.isNaN(endMin) && endMin > startMin
      ? endMin - startMin
      : 0;
  const totalProgramMins = brief.programs.reduce((acc, p) => acc + (Number(p.durationMinutes) || 0), 0);
  const totalBreakMins = brief.breaks.reduce((acc, b) => acc + (Number(b.durationMinutes) || 0), 0);
  const estimatedBuffers = Math.max(0, brief.programs.length - 1) * (brief.transitionBufferMinutes || 0);
  const estimatedTotal = totalProgramMins + totalBreakMins + estimatedBuffers;

  const updateField = <K extends keyof EventBrief>(key: K, value: EventBrief[K]) => {
    const next: EventBrief = { ...brief, [key]: value };
    // If switched to indoor, automatically disable outdoor weather lookup cleanly
    if (key === 'venueSetting' && value === 'indoor') {
      next.weather = {
        enabled: false,
        source: 'none',
        status: 'idle',
      };
    }
    onChange(next);
  };

  const handleAddProgram = () => {
    if (!newProgram.title.trim()) {
      setProgramFormError('Enter a title for the program item.');
      return;
    }
    if (!Number.isFinite(newProgram.durationMinutes) || newProgram.durationMinutes <= 0) {
      setProgramFormError('Duration must be a positive number of minutes.');
      return;
    }
    setProgramFormError(null);
    const created: ProgramItemInput = {
      ...newProgram,
      id: `prog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title: newProgram.title.trim(),
      category: newProgram.category.trim() || 'General',
      durationMinutes: Math.round(newProgram.durationMinutes),
      fixedStartTime: newProgram.fixedStartTime?.trim() || undefined,
      notes: newProgram.notes?.trim() || undefined,
    };
    updateField('programs', [...brief.programs, created]);
    setNewProgram(createEmptyProgram());
  };

  const handleStartEditProgram = (item: ProgramItemInput) => {
    setEditingProgramId(item.id);
    setEditDraft({ ...item, fixedStartTime: item.fixedStartTime ?? '', notes: item.notes ?? '' });
  };

  const handleSaveEditProgram = () => {
    if (!editDraft) return;
    if (!editDraft.title.trim() || editDraft.durationMinutes <= 0) return;
    const updated = brief.programs.map((p) =>
      p.id === editDraft.id
        ? {
            ...editDraft,
            title: editDraft.title.trim(),
            category: editDraft.category.trim() || 'General',
            durationMinutes: Math.round(editDraft.durationMinutes),
            fixedStartTime: editDraft.fixedStartTime?.trim() || undefined,
            notes: editDraft.notes?.trim() || undefined,
          }
        : p
    );
    updateField('programs', updated);
    setEditingProgramId(null);
    setEditDraft(null);
  };

  const handleRemoveProgram = (id: string) => {
    updateField(
      'programs',
      brief.programs.filter((p) => p.id !== id)
    );
    if (editingProgramId === id) {
      setEditingProgramId(null);
      setEditDraft(null);
    }
  };

  const handleAddBreak = () => {
    if (!newBreak.title.trim()) {
      setBreakFormError('Enter a name for the break or meal.');
      return;
    }
    if (!Number.isFinite(newBreak.durationMinutes) || newBreak.durationMinutes <= 0) {
      setBreakFormError('Break duration must be positive.');
      return;
    }
    setBreakFormError(null);
    const created: BreakItemInput = {
      ...newBreak,
      id: `brk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title: newBreak.title.trim(),
      durationMinutes: Math.round(newBreak.durationMinutes),
      preferredTime: newBreak.preferredTime?.trim() || undefined,
    };
    updateField('breaks', [...brief.breaks, created]);
    setNewBreak(createEmptyBreak());
  };

  const handleRemoveBreak = (id: string) => {
    updateField(
      'breaks',
      brief.breaks.filter((b) => b.id !== id)
    );
  };

  const handleToggleWeather = (enabled: boolean) => {
    if (!enabled) {
      updateField('weather', {
        enabled: false,
        source: 'none',
        status: 'idle',
      });
      return;
    }
    updateField('weather', {
      ...brief.weather,
      enabled: true,
      status: brief.weather.status === 'loaded' ? 'loaded' : 'idle',
    });
  };

  const handleCheckWeatherNow = async () => {
    if (brief.venueSetting !== 'outdoor') return;
    updateField('weather', {
      ...brief.weather,
      enabled: true,
      status: 'loading',
      errorMessage: undefined,
    });
    try {
      const res = await checkOutdoorWeatherApi(
        brief.venueLocation,
        brief.eventDate,
        brief.venueSetting
      );
      if (res.available) {
        updateField('weather', {
          enabled: true,
          source: 'live_forecast',
          status: 'loaded',
          locationMatched: res.locationMatched,
          requestedLocation: res.requestedLocation ?? brief.venueLocation.trim(),
          forecastDate: res.forecastDate ?? brief.eventDate,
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
        updateField('weather', {
          enabled: true,
          source: brief.weather.manualScenario ? 'manual' : 'none',
          status: 'unavailable',
          errorMessage: res.reason || 'Weather forecast unavailable.',
          manualScenario: brief.weather.manualScenario,
          checkedAt: res.checkedAt,
        });
      }
    } catch {
      updateField('weather', {
        enabled: true,
        source: brief.weather.manualScenario ? 'manual' : 'none',
        status: 'unavailable',
        errorMessage: 'Weather service unreachable. Pick a manual scenario below or continue without weather.',
      });
    }
  };

  const errorList = Object.values(errors);

  return (
    <div className="space-y-8">
      {/* Intro & Sample/Clear Toolbar */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between pb-6 border-b border-[#E6E1D9]">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] [text-wrap:balance]">
            Event Brief
          </h1>
          <p className="mt-1.5 text-sm text-[#665E57] max-w-2xl">
            Set event logistics, budget, and program lineup.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onLoadSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-white border border-[#E6E1D9] rounded-lg hover:bg-[#F3F0EB] transition-colors whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#7A1F2B]" />
            Load sample
          </button>
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#665E57] bg-white border border-[#E6E1D9] rounded-lg hover:text-[#7A1F2B] hover:border-[#7A1F2B]/40 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Validation summary banner */}
      {errorList.length > 0 && (
        <div
          role="alert"
          className="p-4 bg-[#FBF2F3] border border-[#7A1F2B]/30 rounded-xl text-sm text-[#7A1F2B]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold">Fix {errorList.length} field(s) to continue:</p>
              <ul className="mt-1.5 list-disc list-inside space-y-0.5 text-xs">
                {errorList.slice(0, 6).map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 01: Core Event & Venue */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">01. Event & Venue</h2>
          <span className="text-xs text-[#665E57]">* Required</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label htmlFor="eventName" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Event Name *
            </label>
            <input
              id="eventName"
              type="text"
              value={brief.eventName}
              onChange={(e) => updateField('eventName', e.target.value)}
              placeholder="e.g., Spring Science & Arts Showcase"
              className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white transition-colors"
            />
            {errors.eventName && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.eventName}</p>}
          </div>

          <div>
            <label htmlFor="eventType" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Event Type *
            </label>
            <input
              id="eventType"
              list="event-type-options"
              type="text"
              value={brief.eventType}
              onChange={(e) => updateField('eventType', e.target.value)}
              placeholder="e.g., College Showcase, Annual Day"
              className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white transition-colors"
            />
            <datalist id="event-type-options">
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            {errors.eventType && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.eventType}</p>}
          </div>

          <div>
            <span className="block text-xs font-medium text-[#1C1917] mb-1.5">Venue Setting *</span>
            <div className="inline-flex p-1 bg-[#F3F0EB] rounded-lg w-full sm:w-auto">
              <button
                type="button"
                onClick={() => updateField('venueSetting', 'indoor')}
                className={`flex-1 sm:flex-initial px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  brief.venueSetting === 'indoor'
                    ? 'bg-[#7A1F2B] text-white'
                    : 'text-[#665E57] hover:text-[#1C1917]'
                }`}
              >
                Indoor
              </button>
              <button
                type="button"
                onClick={() => updateField('venueSetting', 'outdoor')}
                className={`flex-1 sm:flex-initial px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  brief.venueSetting === 'outdoor'
                    ? 'bg-[#7A1F2B] text-white'
                    : 'text-[#665E57] hover:text-[#1C1917]'
                }`}
              >
                Outdoor
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="venueLocation" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Venue / Location *
            </label>
            <input
              id="venueLocation"
              type="text"
              value={brief.venueLocation}
              onChange={(e) => updateField('venueLocation', e.target.value)}
              placeholder="e.g., Austin, TX — Main Quad Lawn"
              className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white transition-colors"
            />
            {errors.venueLocation && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.venueLocation}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="eventDate" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Event Date *
            </label>
            <input
              id="eventDate"
              type="date"
              value={brief.eventDate}
              onChange={(e) => updateField('eventDate', e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.eventDate && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.eventDate}</p>}
          </div>

          <div>
            <label htmlFor="startTime" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Start Time *
            </label>
            <input
              id="startTime"
              type="time"
              value={brief.startTime}
              onChange={(e) => updateField('startTime', e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.startTime && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.startTime}</p>}
          </div>

          <div>
            <label htmlFor="endTime" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              End Time *
            </label>
            <input
              id="endTime"
              type="time"
              value={brief.endTime}
              onChange={(e) => updateField('endTime', e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.endTime && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.endTime}</p>}
          </div>

          <div>
            <label htmlFor="transitionBuffer" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Transition Buffer (min)
            </label>
            <input
              id="transitionBuffer"
              type="number"
              min={0}
              max={30}
              value={brief.transitionBufferMinutes}
              onChange={(e) => updateField('transitionBufferMinutes', Math.max(0, Number(e.target.value) || 0))}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.transitionBufferMinutes && (
              <p className="mt-1 text-xs text-[#7A1F2B]">{errors.transitionBufferMinutes}</p>
            )}
          </div>
        </div>

        {/* OPTIONAL WEATHER PLANNING — ONLY FOR OUTDOOR EVENTS, OPT-IN */}
        {brief.venueSetting === 'outdoor' && (
          <div className="pt-4 border-t border-[#E6E1D9] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={brief.weather.enabled}
                  onChange={(e) => handleToggleWeather(e.target.checked)}
                  className="w-4 h-4 accent-[#7A1F2B] rounded"
                />
                <span className="text-sm font-medium text-[#1C1917] inline-flex items-center gap-1.5">
                  <CloudSun className="w-4 h-4 text-[#855D00]" />
                  Outdoor weather check (optional)
                </span>
              </label>

              {brief.weather.enabled && (
                <button
                  type="button"
                  onClick={handleCheckWeatherNow}
                  disabled={brief.weather.status === 'loading' || !brief.venueLocation.trim() || !brief.eventDate.trim()}
                  className="px-3.5 py-1.5 text-xs font-medium text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {brief.weather.status === 'loading' ? 'Checking...' : 'Fetch live forecast'}
                </button>
              )}
            </div>

            {brief.weather.enabled && (
              <div className="bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg p-3.5 space-y-2.5 text-xs">
                {brief.weather.status === 'idle' && (
                  <p className="text-[#665E57]">
                    Fetch Open-Meteo data for <span className="font-medium text-[#1C1917]">{brief.venueLocation || 'location'}</span> ({brief.eventDate || 'date'}), or choose a manual scenario.
                  </p>
                )}

                {brief.weather.status === 'loaded' && brief.weather.source === 'live_forecast' && brief.weather.summary && (
                  <div className="space-y-1">
                    <p className="font-semibold text-[#1C1917]">
                      {brief.weather.locationMatched} ({brief.weather.forecastDate ?? brief.eventDate}) · <span className="font-mono font-normal tabular-nums">{brief.weather.summary}</span>
                    </p>
                    {((brief.weather.forecastDate && brief.weather.forecastDate !== brief.eventDate) ||
                      (brief.weather.requestedLocation &&
                        brief.weather.requestedLocation.trim().toLowerCase() !==
                          brief.venueLocation.trim().toLowerCase())) ? (
                      <p className="text-[#7A1F2B] font-medium">
                        Location or date changed — click <strong>Fetch live forecast</strong> to refresh.
                      </p>
                    ) : (
                      <p className="text-[#665E57]">Open-Meteo daily forecast will be applied to your plan.</p>
                    )}
                  </div>
                )}

                {brief.weather.source === 'manual' && brief.weather.manualScenario && (
                  <p className="text-[#855D00] font-medium">
                    Manual scenario (not live): <span className="text-[#1C1917] font-normal">{brief.weather.manualScenario}</span>
                  </p>
                )}

                {brief.weather.status === 'unavailable' && brief.weather.source !== 'manual' && (
                  <p className="text-[#7A1F2B] font-medium">
                    Unavailable: {brief.weather.errorMessage}
                  </p>
                )}

                <div className="pt-0.5">
                  <label htmlFor="manualWeather" className="block text-xs font-medium text-[#1C1917] mb-1">
                    Manual scenario (optional)
                  </label>
                  <select
                    id="manualWeather"
                    value={brief.weather.manualScenario ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateField('weather', {
                        ...brief.weather,
                        enabled: true,
                        source: val ? 'manual' : brief.weather.summary ? 'live_forecast' : 'none',
                        status: val ? 'manual' : brief.weather.summary ? 'loaded' : 'idle',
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
        )}
      </section>

      {/* SECTION 02: Audience, Mood & Budget */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">02. Audience & Budget</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="md:col-span-2">
            <label htmlFor="audienceType" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Audience Type *
            </label>
            <input
              id="audienceType"
              type="text"
              value={brief.audienceType}
              onChange={(e) => updateField('audienceType', e.target.value)}
              placeholder="e.g., College students, faculty, parents"
              className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.audienceType && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.audienceType}</p>}
          </div>

          <div>
            <label htmlFor="audienceSize" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Audience Size *
            </label>
            <input
              id="audienceSize"
              type="number"
              min={1}
              value={brief.audienceSize || ''}
              onChange={(e) => updateField('audienceSize', Number(e.target.value))}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.audienceSize && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.audienceSize}</p>}
          </div>

          <div className="md:col-span-3">
            <label htmlFor="desiredMood" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Desired Mood *
            </label>
            <input
              id="desiredMood"
              type="text"
              value={brief.desiredMood}
              onChange={(e) => updateField('desiredMood', e.target.value)}
              placeholder="e.g., High-energy and interactive with a strong finale"
              className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.desiredMood && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.desiredMood}</p>}
          </div>

          <div>
            <label htmlFor="totalBudget" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Total Budget *
            </label>
            <input
              id="totalBudget"
              type="number"
              min={1}
              step="any"
              value={brief.totalBudget || ''}
              onChange={(e) => updateField('totalBudget', Number(e.target.value))}
              className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            {errors.totalBudget && <p className="mt-1 text-xs text-[#7A1F2B]">{errors.totalBudget}</p>}
          </div>

          <div>
            <label htmlFor="currency" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Currency *
            </label>
            <select
              id="currency"
              value={brief.currency}
              onChange={(e) => updateField('currency', e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-end">
            <div className="px-3.5 py-2.5 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg text-xs text-[#665E57]">
              Per-attendee average:{' '}
              <span className="font-mono font-semibold text-[#1C1917] tabular-nums">
                {brief.audienceSize > 0 && brief.totalBudget > 0
                  ? `${brief.currency} ${(brief.totalBudget / brief.audienceSize).toFixed(2)}`
                  : '—'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 03: Program Lineup */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">
            03. Programs ({brief.programs.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#665E57] font-mono tabular-nums">
            <span>Est. {formatDuration(estimatedTotal)}</span>
            <span aria-hidden="true">·</span>
            <span>Window {formatDuration(availableWindow)}</span>
            {availableWindow > 0 && estimatedTotal > availableWindow && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[#7A1F2B]">
                  +{estimatedTotal - availableWindow}m over
                </span>
              </>
            )}
          </div>
        </div>

        {errors.programs && <p className="text-xs font-medium text-[#7A1F2B]">{errors.programs}</p>}

        {/* Program List */}
        {brief.programs.length === 0 ? (
          <div className="py-7 px-4 text-center bg-[#FAF9F6] border border-dashed border-[#E6E1D9] rounded-lg">
            <p className="text-sm font-medium text-[#1C1917]">No programs yet</p>
            <p className="mt-1 text-xs text-[#665E57]">Add talks, demos, music, or ceremonies below.</p>
          </div>
        ) : (
          <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg overflow-hidden">
            {brief.programs.map((item, idx) => {
              const isEditing = editingProgramId === item.id && editDraft;
              if (isEditing && editDraft) {
                return (
                  <div key={item.id} className="p-4 bg-[#FFF9DC]/40 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                      <input
                        type="text"
                        value={editDraft.title}
                        onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                        placeholder="Title"
                        className="lg:col-span-2 px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-md"
                      />
                      <input
                        type="text"
                        value={editDraft.category}
                        onChange={(e) => setEditDraft({ ...editDraft, category: e.target.value })}
                        placeholder="Category"
                        className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-md"
                      />
                      <input
                        type="number"
                        min={1}
                        value={editDraft.durationMinutes}
                        onChange={(e) => setEditDraft({ ...editDraft, durationMinutes: Number(e.target.value) })}
                        placeholder="Min"
                        className="px-3 py-2 text-xs font-mono bg-white border border-[#E6E1D9] rounded-md"
                      />
                      <select
                        value={editDraft.energyLevel}
                        onChange={(e) => setEditDraft({ ...editDraft, energyLevel: e.target.value as EnergyLevel })}
                        className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-md"
                      >
                        <option value="low">Low energy</option>
                        <option value="medium">Medium energy</option>
                        <option value="high">High energy</option>
                      </select>
                      <select
                        value={editDraft.priority}
                        onChange={(e) => setEditDraft({ ...editDraft, priority: e.target.value as PriorityLevel })}
                        className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-md"
                      >
                        <option value="essential">Essential</option>
                        <option value="high">High priority</option>
                        <option value="medium">Medium priority</option>
                        <option value="optional">Optional</option>
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-[#665E57]">
                        Fixed start (optional):
                        <input
                          type="time"
                          value={editDraft.fixedStartTime ?? ''}
                          onChange={(e) => setEditDraft({ ...editDraft, fixedStartTime: e.target.value })}
                          className="px-2.5 py-1.5 text-xs font-mono bg-white border border-[#E6E1D9] rounded-md"
                        />
                      </label>
                      <input
                        type="text"
                        value={editDraft.notes ?? ''}
                        onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                        placeholder="Optional stage/AV note"
                        className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-white border border-[#E6E1D9] rounded-md"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          onClick={handleSaveEditProgram}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#7A1F2B] rounded-md hover:bg-[#5F1620]"
                        >
                          <Check className="w-3.5 h-3.5" /> Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProgramId(null);
                            setEditDraft(null);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#665E57] bg-white border border-[#E6E1D9] rounded-md hover:text-[#1C1917]"
                        >
                          <X className="w-3.5 h-3.5" /> Cancel
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              const itemError =
                errors[`program_${item.id}_title`] ||
                errors[`program_${item.id}_duration`] ||
                errors[`program_${item.id}_fixed`];

              return (
                <div
                  key={item.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAF9F6] transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xs font-mono text-[#665E57] tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <p className="text-sm font-medium text-[#1C1917] truncate">{item.title}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#665E57]">
                      <span>{item.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[#1C1917]">{item.durationMinutes} min</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          item.energyLevel === 'high'
                            ? 'text-[#7A1F2B] font-medium'
                            : item.energyLevel === 'medium'
                              ? 'text-[#855D00] font-medium'
                              : 'text-[#665E57]'
                        }
                      >
                        {item.energyLevel[0].toUpperCase() + item.energyLevel.slice(1)} energy
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{item.priority} priority</span>
                      {item.fixedStartTime && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-medium text-[#7A1F2B]">
                            Fixed {item.fixedStartTime}
                          </span>
                        </>
                      )}
                    </div>
                    {item.notes && <p className="text-xs text-[#665E57]">{item.notes}</p>}
                    {itemError && <p className="text-xs font-medium text-[#7A1F2B]">{itemError}</p>}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleStartEditProgram(item)}
                      aria-label={`Edit ${item.title}`}
                      className="p-2 text-[#665E57] hover:text-[#1C1917] hover:bg-[#F3F0EB] rounded-lg transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveProgram(item.id)}
                      aria-label={`Remove ${item.title}`}
                      className="p-2 text-[#665E57] hover:text-[#7A1F2B] hover:bg-[#FBF2F3] rounded-lg transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Add New Program Row */}
        <div className="p-4 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg space-y-3">
          <p className="text-xs font-semibold text-[#1C1917]">Add Program Item</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <input
              type="text"
              value={newProgram.title}
              onChange={(e) => setNewProgram({ ...newProgram, title: e.target.value })}
              placeholder="Program title *"
              className="lg:col-span-2 px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            />
            <input
              type="text"
              value={newProgram.category}
              onChange={(e) => setNewProgram({ ...newProgram, category: e.target.value })}
              placeholder="Category (Talk, Music...)"
              className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            />
            <input
              type="number"
              min={1}
              value={newProgram.durationMinutes}
              onChange={(e) => setNewProgram({ ...newProgram, durationMinutes: Number(e.target.value) })}
              placeholder="Minutes *"
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            />
            <select
              value={newProgram.energyLevel}
              onChange={(e) => setNewProgram({ ...newProgram, energyLevel: e.target.value as EnergyLevel })}
              className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            >
              <option value="high">High energy</option>
              <option value="medium">Medium energy</option>
              <option value="low">Low energy</option>
            </select>
            <select
              value={newProgram.priority}
              onChange={(e) => setNewProgram({ ...newProgram, priority: e.target.value as PriorityLevel })}
              className="px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            >
              <option value="essential">Essential</option>
              <option value="high">High priority</option>
              <option value="medium">Medium priority</option>
              <option value="optional">Optional</option>
            </select>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-[#665E57] whitespace-nowrap">
              Fixed start (optional):
              <input
                type="time"
                value={newProgram.fixedStartTime ?? ''}
                onChange={(e) => setNewProgram({ ...newProgram, fixedStartTime: e.target.value })}
                className="px-2.5 py-1.5 text-xs font-mono bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
              />
            </label>
            <input
              type="text"
              value={newProgram.notes ?? ''}
              onChange={(e) => setNewProgram({ ...newProgram, notes: e.target.value })}
              placeholder="Optional AV, setup, or dependency note"
              className="flex-1 px-3 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            />
            <button
              type="button"
              onClick={handleAddProgram}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add program
            </button>
          </div>
          {programFormError && <p className="text-xs text-[#7A1F2B]">{programFormError}</p>}
        </div>
      </section>

      {/* SECTION 04: Optional Breaks & Meals */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">
            04. Breaks & Meals
          </h2>
        </div>

        {brief.breaks.length > 0 && (
          <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg">
            {brief.breaks.map((b) => (
              <div key={b.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-[#1C1917]">{b.title}</span>
                  <span aria-hidden="true" className="text-[#665E57]">·</span>
                  <span className="capitalize text-[#665E57]">{b.kind}</span>
                  <span aria-hidden="true" className="text-[#665E57]">·</span>
                  <span className="font-mono tabular-nums text-[#1C1917]">{b.durationMinutes} min</span>
                  {b.preferredTime && (
                    <>
                      <span aria-hidden="true" className="text-[#665E57]">·</span>
                      <span className="font-mono text-[#7A1F2B]">Preferred {b.preferredTime}</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveBreak(b.id)}
                  aria-label={`Remove ${b.title}`}
                  className="p-1.5 text-[#665E57] hover:text-[#7A1F2B] rounded-md"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <input
            type="text"
            value={newBreak.title}
            onChange={(e) => setNewBreak({ ...newBreak, title: e.target.value })}
            placeholder="Break or meal title"
            className="lg:col-span-2 px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
          />
          <select
            value={newBreak.kind}
            onChange={(e) => setNewBreak({ ...newBreak, kind: e.target.value as 'break' | 'meal' })}
            className="px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
          >
            <option value="break">Short Break</option>
            <option value="meal">Meal / Refreshments</option>
          </select>
          <div className="flex gap-2">
            <input
              type="number"
              min={5}
              value={newBreak.durationMinutes}
              onChange={(e) => setNewBreak({ ...newBreak, durationMinutes: Number(e.target.value) })}
              placeholder="Min"
              className="w-20 px-2.5 py-2 text-xs font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
            <input
              type="time"
              value={newBreak.preferredTime ?? ''}
              onChange={(e) => setNewBreak({ ...newBreak, preferredTime: e.target.value })}
              title="Optional preferred time"
              className="flex-1 px-2.5 py-2 text-xs font-mono bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={handleAddBreak}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F3F0EB] hover:bg-[#E6E1D9] rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add break
          </button>
        </div>
        {breakFormError && <p className="text-xs text-[#7A1F2B]">{breakFormError}</p>}
      </section>

      {/* SECTION 05: Notes, Restrictions & Preferences */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">
            05. Notes & Restrictions
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="notes" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Notes
            </label>
            <textarea
              id="notes"
              rows={3}
              value={brief.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder="Staffing, volunteers, VIPs..."
              className="w-full px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
          </div>
          <div>
            <label htmlFor="restrictions" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Restrictions
            </label>
            <textarea
              id="restrictions"
              rows={3}
              value={brief.restrictions}
              onChange={(e) => updateField('restrictions', e.target.value)}
              placeholder="Curfew, noise limit, safety rules..."
              className="w-full px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
          </div>
          <div>
            <label htmlFor="preferences" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Pacing Preferences
            </label>
            <textarea
              id="preferences"
              rows={3}
              value={brief.preferences}
              onChange={(e) => updateField('preferences', e.target.value)}
              placeholder="Avoid back-to-back talks, strong finale..."
              className="w-full px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
          </div>
        </div>
      </section>

      {/* Primary Action Footer */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pt-2">
        <p className="text-xs text-[#665E57]">
          {isGenerating && progressLabel ? progressLabel : 'Inputs auto-save locally.'}
        </p>
        <button
          type="button"
          onClick={onGenerate}
          disabled={isGenerating}
          className="px-6 py-3 text-sm font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {isGenerating ? 'Generating...' : 'Generate plan'}
        </button>
      </div>
    </div>
  );
};
