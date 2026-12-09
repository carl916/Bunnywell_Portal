"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Building2, Check, ChevronDown, ChevronLeft, ChevronRight, Info, LineChart, ListChecks, Plus, Search, ShieldCheck, Undo2, X } from "lucide-react";
import type { Session } from "@/lib/experiments/building-integration/reader";
import { go } from "@/components/experiments/building-integration/TaskWorkspace";
import { changeWorks, readWorks, WorksRequestError, type WorksClientCommand } from "@/lib/works/client";
import { filterWorksHistory, filterWorksLocations, filterWorksTasks, formatWorksPercent, normaliseWorksTitle, summarizeWorks } from "@/lib/works/model";
import { WORKS_PERCENTAGES, type WorksHistoryPoint, type WorksLocation, type WorksMode, type WorksPercent, type WorksSnapshot, type WorksSummary, type WorksTask } from "@/lib/works/types";
import s from "./Works.module.css";

type Props = { session: Session; buildingId: string; buildingName: string; accessRevision: string; parameters: URLSearchParams };
type Feedback = { text: string; undo?: { eventId: string; taskId: string; expectedRevision: number } };
type Failure = { text: string; retry?: WorksClientCommand };
const communalSystems = ["Mechanical extract system", "Fire alarm system", "Emergency escape lighting", "Smoke ventilation system", "Sprinkler protection system"];
const shortLabel = (location: WorksLocation) => location.type === "flat" ? location.label.replace(/^flat\s+/i, "") : location.label;
const floorLabel = (name: string) => {
  const normal = name.toLowerCase().trim();
  if (/^(lower ground|lower-ground|lg)( floor)?$/.test(normal)) return "LG";
  if (/^(ground|g)( floor)?$/.test(normal)) return "G";
  const named: Record<string, string> = { first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9" };
  const ordinal = normal.replace(/ floor$/, "");
  return named[ordinal] || (/^\d+(?:st|nd|rd|th)?$/.test(ordinal) ? ordinal.replace(/(?:st|nd|rd|th)$/, "") : name);
};

function ProgressBar({ value, label }: { value: number | null; label: string }) {
  return <span className={s.progressTrack} role={value === null ? undefined : "progressbar"} aria-label={label} aria-valuemin={value === null ? undefined : 0} aria-valuemax={value === null ? undefined : 100} aria-valuenow={value ?? undefined} aria-valuetext={value === null ? undefined : formatWorksPercent(value)}><span style={{ width: `${value ?? 0}%` }} /></span>;
}

function Coverage({ summary, bcReview, scopeUnconfirmed, compact = false }: { summary: WorksSummary; bcReview?: number; scopeUnconfirmed?: number; compact?: boolean }) {
  const notes: string[] = [];
  const unconfirmed = scopeUnconfirmed ?? summary.unconfirmed;
  if (summary.unrecorded || unconfirmed || summary.missingLocations) notes.push(`${summary.recorded} of ${summary.applicable} applicable tasks have a recorded percentage`);
  if (unconfirmed) notes.push(`${unconfirmed} task${unconfirmed === 1 ? "" : "s"} awaiting confirmed scope`);
  if (summary.missingLocations) notes.push(`${summary.missingLocations} location${summary.missingLocations === 1 ? "" : "s"} awaiting a complete baseline`);
  const review = bcReview ?? summary.bcReview;
  if (review) notes.push(`${review} building-control classification${review === 1 ? "" : "s"} awaiting review`);
  if (!notes.length) return null;
  return <p className={s.coverage}>{notes.join(". ")}.{!compact && " Unreported work is not treated as complete."}</p>;
}

function SearchField({ value, onChange, label, placeholder }: { value: string; onChange: (value: string) => void; label: string; placeholder: string }) {
  return <label className={s.search}><Search size={15} aria-hidden="true" /><span className={s.srOnly}>{label}</span><input type="search" value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} /></label>;
}

function FloorTabs({ floors, value, onChange, includeAll = true }: { floors: WorksSnapshot["floors"]; value: string; onChange: (value: string) => void; includeAll?: boolean }) {
  return <div className={s.floorTabs} aria-label="Filter by floor">{includeAll && <button type="button" aria-pressed={value === ""} onClick={() => onChange("")}>All</button>}{floors.map(floor => <button key={floor.id} type="button" title={floor.name} aria-label={floor.name} aria-pressed={value === floor.id} onClick={() => onChange(floor.id)}>{floorLabel(floor.name)}</button>)}</div>;
}

function LocationPicker({ snapshot, mode, selected, onSelect, inDialog = false }: { snapshot: WorksSnapshot; mode: WorksMode; selected?: WorksLocation; onSelect: (location: WorksLocation) => void; inDialog?: boolean }) {
  const [query, setQuery] = useState("");
  const [floor, setFloor] = useState(selected?.floorId || "");
  const locations = filterWorksLocations(snapshot.locations, { mode });
  const visible = locations.filter(location => query ? `${location.label} ${location.floorName || ""}`.toLowerCase().includes(query.toLowerCase().trim()) : mode === "communal" || !floor || location.floorId === floor);
  return <div className={inDialog ? undefined : s.picker}>
    <div className={s.pickerHeading}><strong>{mode === "flats" ? "Find a flat" : "Choose an area"}</strong><span className={s.muted}>{locations.length} {mode === "flats" ? "flats" : "areas"}</span></div>
    <SearchField value={query} onChange={setQuery} label={mode === "flats" ? "Search flat number" : "Search communal area"} placeholder={mode === "flats" ? "Search flat number" : "Search area"} />
    {mode === "flats" && <FloorTabs floors={snapshot.floors} value={floor} onChange={setFloor} includeAll={false} />}
    {mode === "communal" && <p className={s.help}>Floor works and shared systems have separate scope.</p>}
    <div className={`${s.locationGrid} ${mode === "communal" ? s.areaGrid : ""}`}>
      {visible.map(location => {
        const summary = summarizeWorks(snapshot.tasks.filter(task => task.location_id === location.id), [location]);
        return <button type="button" key={location.id} aria-label={`Open ${location.label}`} aria-current={selected?.id === location.id} onClick={() => onSelect(location)}><strong>{shortLabel(location)}</strong><small>{summary.applicable ? `${summary.remaining} left` : summary.emptyConfirmed ? "No applicable tasks" : "Not reported"}</small></button>;
      })}
    </div>
    {!visible.length && <p className={s.help}>{locations.length ? "No matching locations. Try another search or floor." : "No locations are configured for this building yet."}</p>}
  </div>;
}

function Sheet({ title, buildingName, children, onClose, busy = false }: { title: string; buildingName: string; children: ReactNode; onClose: () => void; busy?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const element = dialog.current; element?.showModal(); element?.querySelector<HTMLInputElement>("input")?.focus(); return () => element?.close(); }, []);
  return <dialog ref={dialog} className={s.dialog} aria-labelledby="works-sheet-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClick={event => { if (event.target === dialog.current && !busy) onClose(); }}><div className={s.dialogInner}><div className={s.dialogHead}><div><p className={s.eyebrow}>{buildingName}</p><h2 id="works-sheet-title">{title}</h2></div><button type="button" aria-label="Close" disabled={busy} onClick={onClose}><X size={20} /></button></div>{children}</div></dialog>;
}

function AddTask({ snapshot, mode, location, buildingName, busy, failure, onClose, onSubmit, onRetry }: { snapshot: WorksSnapshot; mode: WorksMode; location: WorksLocation; buildingName: string; busy: boolean; failure: Failure | null; onClose: () => void; onSubmit: (title: string, required: boolean, destinations: string[]) => void; onRetry: () => void }) {
  const [title, setTitle] = useState("");
  const [required, setRequired] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(new Set([location.id]));
  const [floor, setFloor] = useState(location.floorId || "");
  const [search, setSearch] = useState("");
  const locations = filterWorksLocations(snapshot.locations, { mode });
  const visible = locations.filter(item => search ? `${item.label} ${item.floorName || ""}`.toLowerCase().includes(search.toLowerCase().trim()) : mode === "communal" || !floor || item.floorId === floor);
  const duplicateCount = locations.filter(item => selected.has(item.id) && title.trim() && snapshot.tasks.some(task => task.location_id === item.id && normaliseWorksTitle(task.title) === normaliseWorksTitle(title))).length;
  const noun = mode === "flats" ? "flats" : "areas";
  const submit = (event: FormEvent) => { event.preventDefault(); if (!busy && title.trim()) onSubmit(title.trim(), required, [...selected]); };
  return <Sheet title="Add a task" buildingName={buildingName} onClose={onClose} busy={busy}><form onSubmit={submit} className={s.dialogInner}>
    <div className={s.dialogBody}>
      <label className={s.field}>What needs doing?<input autoFocus value={title} onChange={event => setTitle(event.target.value)} required maxLength={500} disabled={busy} list={mode === "communal" ? "works-system-suggestions" : undefined} autoComplete="off" /></label>
      {mode === "communal" && <datalist id="works-system-suggestions">{communalSystems.map(name => <option key={name} value={name} />)}</datalist>}
      <p className={s.help}>Keep the description short and clear.</p>
      <label className={s.checkField}><input type="checkbox" checked={required} disabled={busy} onChange={event => setRequired(event.target.checked)} /><span><strong>Required for building control</strong><small>Flag this task for the building-control checklist.</small></span><span className={s.bc}>BC</span></label>
      <div className={s.addingTo}><Building2 size={16} /><span>Adding to {location.label}</span><Check size={18} aria-label="Selected" /></div>
      <button className={s.expand} type="button" aria-expanded={expanded} aria-controls="works-destinations" onClick={() => setExpanded(value => !value)}><Plus size={16} /><span>Also add to other {noun}</span><ChevronDown size={16} style={expanded ? { transform: "rotate(180deg)" } : undefined} /></button>
      {expanded && <div id="works-destinations">
        <div className={s.selectionActions}><strong>{selected.size} selected</strong><button type="button" disabled={busy} onClick={() => setSelected(new Set(locations.map(item => item.id)))}>Select all {locations.length}</button><button type="button" disabled={busy} onClick={() => setSelected(new Set([location.id]))}>Only this {mode === "flats" ? "flat" : "area"}</button></div>
        {mode === "flats" && <FloorTabs floors={snapshot.floors} value={floor} onChange={setFloor} />}
        <SearchField value={search} onChange={setSearch} label={`Find ${mode === "flats" ? "a flat" : "an area"} to add this task to`} placeholder={mode === "flats" ? "Find a flat" : "Find an area"} />
        <div className={`${s.selectionGrid} ${mode === "communal" ? s.areaSelection : ""}`}>{visible.map(item => <button key={item.id} type="button" aria-label={`${selected.has(item.id) ? "Selected" : "Select"} ${item.label}`} aria-pressed={selected.has(item.id)} aria-disabled={item.id === location.id || busy} onClick={() => { if (item.id === location.id || busy) return; setSelected(previous => { const next = new Set(previous); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; }); }}>{selected.has(item.id) && <Check size={12} />}{shortLabel(item)}</button>)}</div>
        {!visible.length && <p className={s.help}>No matching destinations.</p>}
        <p className={s.help}><strong>{selected.size} {noun} selected.</strong> The task will start at 0% in each selected location.</p>
      </div>}
      {!expanded && <p className={s.help}>This task will start at 0%. No other details needed.</p>}
      {duplicateCount > 0 && <p className={s.coverage}>{duplicateCount} selected location{duplicateCount === 1 ? " already has" : "s already have"} this exact description. Existing tasks will be skipped; their progress and BC classification will be kept.</p>}
      {failure && <div className={s.error} role="alert"><span>{failure.text}</span>{failure.retry && <button className={s.button} type="button" onClick={onRetry} disabled={busy}>Retry save</button>}</div>}
    </div>
    <div className={s.dialogFoot}><button className={s.button} type="button" onClick={onClose} disabled={busy}>Cancel</button><button className={s.primary} type="submit" disabled={busy || !title.trim()}>{busy ? "Saving…" : selected.size === 1 ? `Add to ${location.label}` : `Add to ${selected.size} ${noun}`}</button></div>
  </form></Sheet>;
}

function PercentageControl({ task, disabled, onChange }: { task: WorksTask; disabled: boolean; onChange: (task: WorksTask, value: WorksPercent) => void }) {
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % WORKS_PERCENTAGES.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index + WORKS_PERCENTAGES.length - 1) % WORKS_PERCENTAGES.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = WORKS_PERCENTAGES.length - 1;
    else return;
    event.preventDefault();
    if (disabled) return;
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button");
    buttons?.[next]?.focus();
    onChange(task, WORKS_PERCENTAGES[next]);
  };
  return <div className={s.taskControls}>{task.progress_percent === null && <span className={s.unrecorded}>Set progress</span>}<div className={s.percentageControl} role="radiogroup" aria-label={`${task.title} progress`} aria-disabled={disabled}>{WORKS_PERCENTAGES.map((value, index) => <button key={value} type="button" role="radio" aria-checked={task.progress_percent === value} aria-label={`${task.title}: ${value}% complete`} tabIndex={task.progress_percent === value || task.progress_percent === null && index === 0 ? 0 : -1} data-zero={value === 0} aria-disabled={disabled} onKeyDown={event => onKey(event, index)} onClick={() => { if (!disabled) onChange(task, value); }}>{value}%</button>)}</div></div>;
}

function HistoryChart({ points, remaining }: { points: WorksHistoryPoint[]; remaining: boolean }) {
  const usable = points.filter(point => remaining || point.progressPercent !== null);
  if (!usable.length) return <div className={s.empty}><strong>{remaining ? "No comparable observations yet" : "Percentage history is not available yet"}</strong>{points.some(point => point.basis === "binary") ? "Earlier binary reports can establish completion counts, but not partial percentages. Percentage history starts when assessed values are recorded." : "Saved progress observations will appear here. No dates or progress estimates have been filled in."}</div>;
  const max = remaining ? Math.max(1, ...usable.map(point => point.remaining)) : 100;
  const time = (date: string) => Date.parse(date.length === 10 ? `${date}T12:00:00Z` : date);
  const first = Math.min(...usable.map(point => time(point.date))), last = Math.max(...usable.map(point => time(point.date)));
  const x = (point: WorksHistoryPoint) => first === last ? 270 : 55 + (time(point.date) - first) / (last - first) * 430;
  const y = (point: WorksHistoryPoint) => 195 - (remaining ? point.remaining : point.progressPercent!) / max * 160;
  const dateLabel = (date: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" }).format(new Date(time(date)));
  const groups = new Set(usable.map(point => point.comparabilityKey));
  return <>
    <svg className={s.chart} viewBox="0 0 520 230" role="img" aria-label={`${remaining ? "Remaining tasks" : "Recorded task progress"} at ${usable.length} observed dates. Exact totals follow below.`}>
      {[0, .5, 1].map(fraction => <g key={fraction}><line x1="55" x2="485" y1={195 - fraction * 160} y2={195 - fraction * 160} stroke="#e7e9e3" /><text x="6" y={199 - fraction * 160}>{remaining ? Math.round(max * fraction) : `${fraction * 100}%`}</text></g>)}
      {usable.map((point, index) => <circle key={`${point.date}:${point.comparabilityKey}:${index}`} cx={x(point)} cy={y(point)} r={5} fill={point.basis === "binary" || point.basis === "group" ? "#b28b37" : "#187951"} stroke="#fff" strokeWidth="2"><title>{dateLabel(point.date)}: {remaining ? `${point.remaining} remaining` : formatWorksPercent(point.progressPercent)}; {point.recorded} of {point.applicable} recorded</title></circle>)}
      <text x="55" y="223">{dateLabel(usable[0].date)}</text>{first !== last && <text x="485" y="223" textAnchor="end">{dateLabel(usable[usable.length - 1].date)}</text>}
    </svg>
    <div className={s.chartLegend}><span />Observed totals only · no estimates between dates</div>
    {groups.size > 1 && <p className={s.coverage}>The work scope changed between observations. Different comparison populations are kept separate.</p>}
    {usable.some(point => point.recorded < point.applicable) && !remaining && <p className={s.coverage}>Recorded task progress covers only assessed percentages. Coverage differs by observation.</p>}
    <details className={s.notes}><summary>Observed totals and coverage</summary><table className={s.historyTable}><thead><tr><th>Date</th><th>{remaining ? "Remaining" : "Progress"}</th><th>Coverage</th></tr></thead><tbody>{points.map((point, index) => <tr key={`${point.date}:${point.comparabilityKey}:${index}`}><td>{dateLabel(point.date)}</td><td>{remaining ? point.remaining : formatWorksPercent(point.progressPercent)}</td><td>{point.recorded}/{point.applicable}{point.basis === "binary" ? " · binary evidence" : " recorded"}{point.coverageNote && <span> · {point.coverageNote}</span>}</td></tr>)}</tbody></table></details>
  </>;
}

function Reporting({ snapshot, mode, onOpen }: { snapshot: WorksSnapshot; mode: WorksMode; onOpen: (location: WorksLocation) => void }) {
  const [floor, setFloor] = useState("");
  const [bcOnly, setBcOnly] = useState(false);
  const [trajectory, setTrajectory] = useState<"progress" | "remaining">("progress");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const filter = { mode, floorId: floor, bcOnly };
  const locations = filterWorksLocations(snapshot.locations, filter);
  const tasks = filterWorksTasks(snapshot, filter);
  const summary = summarizeWorks(tasks, locations);
  const scopeSummary = summarizeWorks(filterWorksTasks(snapshot, { mode, floorId: floor }), locations);
  const points = filterWorksHistory(snapshot.history, filter);
  const changes = points.reduce((all, point) => ({ completions: all.completions + point.completions, additions: all.additions + point.additions, reopenings: all.reopenings + point.reopenings, corrections: all.corrections + point.corrections, scopeAdjustments: all.scopeAdjustments + point.scopeAdjustments }), { completions: 0, additions: 0, reopenings: 0, corrections: 0, scopeAdjustments: 0 });
  const scopeName = snapshot.floors.find(item => item.id === floor)?.name || "Whole building";
  const visibleLocations = locations.filter(location => `${location.label} ${location.floorName || ""}`.toLowerCase().includes(search.toLowerCase().trim()));
  const comparisons = mode === "flats" ? snapshot.floors.map(item => ({ id: item.id, name: item.name, locations: filterWorksLocations(snapshot.locations, { mode, floorId: item.id }) })) : filterWorksLocations(snapshot.locations, { mode }).map(location => ({ id: location.id, name: location.label, locations: [location] }));
  const unresolvedFilteredScope = bcOnly && (scopeSummary.bcReview > 0 || scopeSummary.unconfirmed > 0);
  const summaryLabel = unresolvedFilteredScope ? "Recorded task progress" : summary.label === "Task progress" ? "Overall task progress" : summary.label;
  const noScope = summary.applicable === 0 && (!summary.emptyConfirmed || unresolvedFilteredScope);
  return <>
    <div className={s.reportIntro}><h2>Progress at a glance</h2><p>What remains, where it sits, and how it is moving.</p></div>
    <div className={s.reportFilters}><label className={s.scopeSelect}>View<select aria-label="Reporting floor" value={floor} onChange={event => { setFloor(event.target.value); setShowAll(false); }}><option value="">Whole building</option>{snapshot.floors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label className={s.bcFilter}><ShieldCheck size={16} /><span>Building control only</span><input type="checkbox" checked={bcOnly} onChange={event => setBcOnly(event.target.checked)} /></label></div>
    <section className={s.statsCard} aria-label="Works summary"><div className={s.stats}><div><span>Tasks remaining</span><strong>{noScope ? "—" : summary.remaining}</strong><small>{noScope ? "Awaiting baseline" : `Across ${locations.length} ${mode === "flats" ? "flats" : "areas"}`}</small></div><div><span>Fully complete</span><strong>{noScope ? "—" : summary.fullyComplete}</strong><small>Tasks at 100%</small></div><div><span>BC remaining</span><strong>{noScope ? "—" : summary.bcRemaining}</strong><small>Included in remaining tasks</small></div></div><div className={s.reportProgress}><div className={s.progressTitle}><span>{summaryLabel}</span><strong>{formatWorksPercent(summary.progressPercent)}</strong></div><ProgressBar value={summary.progressPercent} label={summaryLabel} /><p>{summary.emptyConfirmed ? unresolvedFilteredScope ? "No confirmed applicable building-control tasks in this scope." : "No applicable tasks in the reviewed scope." : "Each task counts equally. Partial progress is included."}</p><Coverage summary={summary} bcReview={scopeSummary.bcReview} scopeUnconfirmed={scopeSummary.unconfirmed} /></div></section>
    <div className={s.reportGrid}>
      <section className={s.reportCard} aria-label="Task progress over time"><div className={s.reportCardHead}><h3>Task progress over time</h3><p>{scopeName} · {bcOnly ? "Building control tasks" : "All tasks"}</p></div><div className={s.chartBody}><div className={s.segmented}><button type="button" aria-pressed={trajectory === "progress"} onClick={() => setTrajectory("progress")}>Progress</button><button type="button" aria-pressed={trajectory === "remaining"} onClick={() => setTrajectory("remaining")}>Remaining</button></div><HistoryChart points={points} remaining={trajectory === "remaining"} /></div><div className={s.changes}><strong>Task-count changes</strong><p>Partial increases affect the percentage, not fully-complete counts.</p><div className={s.changesGrid}><div><strong>{changes.completions}</strong><span>Reached 100%</span></div><div><strong>{changes.additions}</strong><span>New tasks</span></div><div><strong>{changes.reopenings}</strong><span>Reopened</span></div></div>{(changes.corrections > 0 || changes.scopeAdjustments > 0) && <p className={s.changesNote}>{changes.corrections} correction{changes.corrections === 1 ? "" : "s"} · {changes.scopeAdjustments} scope/coverage adjustment{changes.scopeAdjustments === 1 ? "" : "s"}. These are kept separate from completed work.</p>}</div></section>
      <section className={s.reportCard} aria-label={mode === "flats" ? "Progress by floor" : "Progress by communal area"}><div className={s.reportCardHead}><h3>{mode === "flats" ? "Progress by floor" : "Progress by area"}</h3><p>{mode === "flats" ? "Tap a floor to focus the report" : "Tap an area to open its checklist"}</p></div><div className={s.comparison}><div className={s.comparisonLabels}><span>Location</span><span>Left</span><span>BC left</span></div>{comparisons.map(item => {
        const ids = new Set(item.locations.map(location => location.id));
        const sum = summarizeWorks(snapshot.tasks.filter(task => ids.has(task.location_id) && (!bcOnly || task.bc_classification === "required")), item.locations);
        return <button type="button" key={item.id} aria-pressed={mode === "flats" ? floor === item.id : undefined} onClick={() => mode === "flats" ? setFloor(value => value === item.id ? "" : item.id) : onOpen(item.locations[0])}><span className={s.comparisonTop}><strong>{item.name}</strong><strong>{sum.applicable || sum.emptyConfirmed ? sum.remaining : "—"}</strong><strong>{sum.applicable || sum.emptyConfirmed ? sum.bcRemaining : "—"}</strong></span><small>{sum.applicable ? `${formatWorksPercent(sum.progressPercent)} · ${sum.fullyComplete}/${sum.applicable} complete` : sum.emptyConfirmed ? "No applicable tasks" : "Awaiting baseline"}{sum.missingLocations > 0 && sum.applicable > 0 ? " · partial coverage" : ""}</small><ProgressBar value={sum.progressPercent} label={`${item.name} recorded task progress`} /></button>;
      })}{!comparisons.length && <p className={s.help}>No configured {mode === "flats" ? "floors" : "areas"} yet.</p>}</div></section>
    </div>
    <section className={s.reportCard} aria-label={mode === "flats" ? "Flat overview" : "Area overview"}><div className={s.overviewHead}><div><h3>{mode === "flats" ? "Flat overview" : "Area overview"}</h3><p>Select a location to open its checklist.</p></div><SearchField value={search} onChange={value => { setSearch(value); setShowAll(false); }} label={mode === "flats" ? "Find a flat in the overview" : "Find an area in the overview"} placeholder={mode === "flats" ? "Find a flat" : "Find an area"} /></div><div className={s.overviewMeta}><span>{visibleLocations.length} {mode === "flats" ? "flats" : "areas"}</span><span>{bcOnly ? "Building control tasks" : "All tasks"}</span></div>{visibleLocations.slice(0, showAll ? undefined : 15).map(location => {
      const sum = summarizeWorks(tasks.filter(task => task.location_id === location.id), [location]);
      return <button key={location.id} type="button" className={s.overviewRow} aria-label={`Open ${location.label} checklist`} onClick={() => onOpen(location)}><span className={s.overviewName}><strong>{location.label}</strong><small>{location.floorName || "Shared / whole building"}</small></span><span className={s.overviewNumber}><strong>{sum.applicable || sum.emptyConfirmed ? sum.remaining : "—"}</strong><small>remaining</small></span><span className={s.overviewNumber}><strong>{sum.applicable || sum.emptyConfirmed ? sum.bcRemaining : "—"}</strong><small>BC left</small></span><span className={s.overviewProgress}><span className={s.progressTitle}><span>{sum.applicable ? `${sum.fullyComplete} of ${sum.applicable} fully complete` : sum.emptyConfirmed ? "No applicable tasks" : "Awaiting baseline"}</span><strong>{formatWorksPercent(sum.progressPercent)}</strong></span><ProgressBar value={sum.progressPercent} label={`${location.label} recorded task progress`} /><p>{sum.unrecorded ? `${sum.recorded}/${sum.applicable} percentages recorded` : sum.missingLocations ? "Baseline coverage incomplete" : "Average task progress"}</p></span><ChevronRight size={16} /></button>;
    })}{!visibleLocations.length && <div className={s.empty}>No matching locations.</div>}<div className={s.overviewFooter}><span>Showing {Math.min(visibleLocations.length, showAll ? visibleLocations.length : 15)} of {visibleLocations.length}</span>{visibleLocations.length > 15 && <button type="button" className={s.textButton} onClick={() => setShowAll(value => !value)}>{showAll ? "Show fewer" : `Show all ${visibleLocations.length}`}</button>}</div></section>
    <details className={s.notes}><summary>About progress and earlier reports</summary><p>Progress is the average of recorded percentages across applicable tasks, with each task counted equally. It is a works measure, separate from valuation, sales, snags and statutory acceptance. A task reaches 100% when the whole description is finished, including commissioning where specified.</p><p>Unknown percentages, unconfirmed scope and unresolved building-control classifications stay visible. New tasks start at 0%, so adding scope can reduce the average without undoing completed work.</p><p>Older open/complete reports support completion counts and date evidence. They do not establish partial percentages. Earlier broad tasks and current detailed tasks are compared only where reviewed mappings support the same scope. Corrections and scope adjustments are kept separate from physical progress.</p></details>
  </>;
}

export default function WorksWorkspace({ session, buildingId, buildingName, accessRevision, parameters }: Props) {
  const [snapshot, setSnapshot] = useState<WorksSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [list, setList] = useState<"remaining" | "complete">("remaining");
  const [reload, setReload] = useState(0);
  const readController = useRef<AbortController | null>(null);
  const writeController = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mutation = useRef(false);
  const mounted = useRef(true);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const current = useRef(snapshot);
  useEffect(() => { current.current = snapshot; }, [snapshot]);
  const mode: WorksMode = parameters.get("mode") === "communal" ? "communal" : "flats";
  const reporting = parameters.get("works") === "reporting";
  const locations = useMemo(() => snapshot ? filterWorksLocations(snapshot.locations, { mode }) : [], [snapshot, mode]);
  const location = locations.find(item => item.id === parameters.get("location")) || locations[0];
  const locationTasks = useMemo(() => snapshot && location ? snapshot.tasks.filter(task => task.location_id === location.id) : [], [snapshot, location]);
  const summary = summarizeWorks(locationTasks, location ? [location] : []);
  const tasks = locationTasks.filter(task => task.applicability === "applicable" && (list === "complete" ? task.progress_percent === 100 : task.progress_percent !== 100));
  const index = location ? locations.findIndex(item => item.id === location.id) : -1;
  const navigate = (values: Record<string, string>) => go({ view: "works", building: buildingId, mode, works: reporting ? "reporting" : "update", ...(location ? { location: location.id } : {}), ...values });
  const selectLocation = (next: WorksLocation) => { setPickerOpen(false); setFeedback(null); setFailure(null); setList("remaining"); navigate({ works: "update", mode: next.type === "flat" ? "flats" : "communal", location: next.id }); };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; readController.current?.abort(); writeController.current?.abort(); };
  }, []);

  useEffect(() => {
    const request = ++generation.current;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    void readWorks(session, buildingId, accessRevision, controller.signal).then(value => {
      if (!controller.signal.aborted && request === generation.current) { setSnapshot(value); setFailure(null); setLoading(false); }
    }).catch(error => {
      if (controller.signal.aborted || request !== generation.current) return;
      if (error instanceof WorksRequestError && [401, 403].includes(error.status)) setSnapshot(null);
      setFailure({ text: error instanceof Error ? error.message : "Works could not be loaded." }); setLoading(false);
    });
    return () => controller.abort();
  }, [session, buildingId, accessRevision, reload]);

  useEffect(() => {
    const recheck = () => { if (!mutation.current && !adding) setReload(value => value + 1); };
    window.addEventListener("workspace-revalidate", recheck);
    return () => window.removeEventListener("workspace-revalidate", recheck);
  }, [adding]);

  const execute = useCallback(async (command: WorksClientCommand) => {
    if (mutation.current) return;
    mutation.current = true;
    const request = ++generation.current;
    readController.current?.abort();
    const controller = new AbortController();
    writeController.current = controller;
    setBusy(command.action); setFailure(null); setLoading(false);
    const before = current.current?.tasks.find(task => task.id === command.taskId);
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      const result = await changeWorks(session, command, controller.signal);
      if (!mounted.current || request !== generation.current) return;
      setSnapshot(result.snapshot);
      if (command.action === "add") {
        setAdding(false);
        setFeedback({ text: `${result.created ?? 0} task${result.created === 1 ? "" : "s"} added at 0%.${result.skipped ? ` ${result.skipped} existing match${result.skipped === 1 ? " was" : "es were"} skipped; progress and BC classification kept.` : ""}` });
      } else if (command.action === "undo") setFeedback({ text: "Previous progress restored." });
      else {
        const saved = result.snapshot.tasks.find(task => task.id === command.taskId);
        setFeedback({ text: `${before?.title || "Task"} saved at ${saved?.progress_percent ?? command.progressPercent}%.`, ...(result.eventId && saved ? { undo: { eventId: result.eventId, taskId: saved.id, expectedRevision: saved.revision } } : {}) });
      }
      requestAnimationFrame(() => { if (focused?.isConnected) focused.focus({ preventScroll: true }); else feedbackRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }); });
    } catch (error) {
      if (controller.signal.aborted || !mounted.current || request !== generation.current) return;
      if (error instanceof WorksRequestError && error.snapshot) setSnapshot(error.snapshot);
      const denied = error instanceof WorksRequestError && [401, 403].includes(error.status);
      if (denied) setSnapshot(null);
      const conflict = error instanceof WorksRequestError && error.status === 409;
      setFeedback(null);
      setFailure({ text: conflict ? `${error.message} The latest saved values are shown. Review them before choosing again.` : error instanceof Error ? error.message : "The save could not be confirmed. Retry to check it safely.", ...(!conflict && !denied ? { retry: command } : {}) });
    } finally {
      mutation.current = false;
      if (mounted.current) setBusy("");
    }
  }, [session]);

  const commandBase = () => ({ buildingId, accessRevision, requestId: crypto.randomUUID() });
  const update = (task: WorksTask, progressPercent: WorksPercent) => {
    if (busy || !snapshot?.canWrite || task.progress_percent === progressPercent) return;
    void execute({ ...commandBase(), action: "progress", taskId: task.id, expectedRevision: task.revision, progressPercent });
  };
  const undo = () => { if (feedback?.undo) void execute({ ...commandBase(), action: "undo", ...feedback.undo }); };
  const openAdd = () => { setFailure(null); setAdding(true); };
  const retry = () => { if (failure?.retry) void execute(failure.retry); else setReload(value => value + 1); };
  const progressLabel = summary.label === "Task progress" ? "Overall task progress" : summary.label;

  return <section className={s.works} aria-label="Works" data-works-mode={mode}>
    <nav className={s.tabs} aria-label="Works views"><button type="button" className={!reporting ? s.activeTab : ""} aria-current={!reporting ? "page" : undefined} onClick={() => navigate({ works: "update" })}><ListChecks size={17} />Update works</button><button type="button" className={reporting ? s.activeTab : ""} aria-current={reporting ? "page" : undefined} onClick={() => navigate({ works: "reporting" })}><LineChart size={17} />Reporting</button></nav>
    <header className={s.pageHeading}><div><p className={s.eyebrow}>{buildingName}</p><h1 tabIndex={-1}>{reporting ? "Works reporting" : "Daily works"}</h1></div><div className={s.segmented} aria-label="Works locations"><button type="button" aria-pressed={mode === "flats"} onClick={() => { setFeedback(null); navigate({ mode: "flats", location: "" }); }}>Flats{snapshot && <small>{snapshot.locations.filter(item => item.type === "flat").length}</small>}</button><button type="button" aria-pressed={mode === "communal"} onClick={() => { setFeedback(null); navigate({ mode: "communal", location: "" }); }}>Communal areas</button></div></header>
    {failure && !adding && <div className={s.error} role="alert"><span>{failure.text}</span><button className={s.button} type="button" disabled={!!busy} onClick={retry}>{failure.retry ? "Retry save" : "Refresh works"}</button></div>}
    {feedback && <div className={s.saveNotice} role="status" ref={feedbackRef}><Check size={16} /><span>{feedback.text}</span>{feedback.undo && <button type="button" className={s.textButton} disabled={!!busy} onClick={undo}><Undo2 size={15} />Undo</button>}<button type="button" className={s.textButton} aria-label="Dismiss confirmation" onClick={() => setFeedback(null)}><X size={16} /></button></div>}
    {loading && !snapshot ? <div className={s.loading} role="status">Loading works for {buildingName}…</div> : !snapshot ? !failure && <div className={s.empty}>Works is unavailable. Please refresh.</div> : reporting ? <Reporting key={mode} snapshot={snapshot} mode={mode} onOpen={selectLocation} /> : <>
      <div className={s.dailyGrid}>
        <aside className={s.pickerColumn}><LocationPicker key={`${mode}:${location?.floorId}`} snapshot={snapshot} mode={mode} selected={location} onSelect={selectLocation} /><p className={s.pickerHelp}>Select a location, then choose how much of each task is complete.</p></aside>
        <div className={s.taskColumn}>
          {location ? <>
            <section className={s.locationCard} aria-label="Selected works location"><div className={s.locationHeading}><span className={s.locationIcon}><Building2 size={22} /></span><div className={s.locationTitle}><h2>{location.label}</h2><p>{location.floorName || "Shared / whole building"} · {buildingName}</p></div><button type="button" className={`${s.button} ${s.mobileChange}`} onClick={() => setPickerOpen(true)}>Change <ChevronDown size={14} /></button>{snapshot.canWrite && <button type="button" className={`${s.primary} ${s.desktopAdd}`} disabled={!!busy} onClick={openAdd}><Plus size={17} />Add task</button>}</div><div className={s.progressTitle}><span>{progressLabel}</span><strong>{formatWorksPercent(summary.progressPercent)}</strong></div><ProgressBar value={summary.progressPercent} label={`${location.label}: ${progressLabel}`} /><div className={s.progressFoot}><span>{summary.applicable ? <><strong>{summary.fullyComplete}</strong> of {summary.applicable} fully complete</> : summary.emptyConfirmed ? "No applicable tasks" : "Awaiting task baseline"}</span><span>Each task counts equally</span></div><Coverage summary={summary} compact /><div className={s.arrows}>{index > 0 && <button type="button" className={s.button} onClick={() => selectLocation(locations[index - 1])} aria-label={`Previous: ${locations[index - 1].label}`}><ChevronLeft size={17} />{locations[index - 1].label}</button>}{index < locations.length - 1 && <button type="button" className={s.button} onClick={() => selectLocation(locations[index + 1])} aria-label={`Next: ${locations[index + 1].label}`}>{locations[index + 1].label}<ChevronRight size={17} /></button>}</div></section>
            <section className={s.taskList} aria-label={`${location.label} tasks`} aria-busy={!!busy}><div className={s.listTabs} role="tablist" aria-label="Task status"><button type="button" role="tab" aria-selected={list === "remaining"} aria-controls="works-task-panel" onClick={() => setList("remaining")}>Remaining <span className={s.count}>{summary.remaining}</span></button><button type="button" role="tab" aria-selected={list === "complete"} aria-controls="works-task-panel" onClick={() => setList("complete")}>Complete <span className={s.count}>{summary.fullyComplete}</span></button></div><div className={s.listIntro}><span>{busy ? "Saving…" : "Choose a percentage for each task"}</span><span className={s.bcLegend}><span className={s.bc}>BC</span>Building control</span></div><div id="works-task-panel" role="tabpanel" aria-label={list === "remaining" ? "Remaining tasks" : "Complete tasks"}><ul className={s.tasks}>{tasks.map(task => <li className={s.taskRow} key={task.id} data-works-task={task.id}><div className={s.taskDescription}><span>{task.title}</span>{task.bc_classification === "required" && <span className={s.bc} aria-label="Required for building control">BC</span>}{task.bc_classification === "review" && <span className={s.bcReview}>BC review</span>}</div><PercentageControl task={task} disabled={!!busy || !snapshot.canWrite} onChange={update} /></li>)}</ul>{!tasks.length && <div className={s.empty}><strong>{list === "complete" ? "No tasks at 100% yet" : summary.emptyConfirmed ? "No applicable tasks" : summary.applicable > 0 && summary.remaining === 0 ? "All recorded tasks are fully complete" : "No tasks recorded here yet"}</strong>{list === "complete" ? "Tasks move here only when recorded at 100%." : summary.emptyConfirmed ? "The reviewed baseline confirms there are no applicable tasks for this location." : summary.applicable > 0 && summary.remaining === 0 ? summary.missingLocations || summary.unconfirmed ? "Scope is still awaiting review; this is not a whole-location completion claim." : "You can review completed tasks or add further work." : "Await the reviewed task baseline, or add newly identified work. No progress has been assumed."}</div>}</div><div className={s.listFooter}><span>{tasks.length} {list === "complete" ? "fully complete" : "remaining"} task{tasks.length === 1 ? "" : "s"} · {location.label}</span>{snapshot.canWrite && <button className={s.textButton} type="button" disabled={!!busy} onClick={openAdd}><Plus size={14} />Add task</button>}</div></section>
            <p className={s.tip}><Info size={13} />Update progress as work moves on. You can reduce it if needed.</p>
            {snapshot.canWrite && <div className={s.mobileBar}><div><strong>{location.label}</strong><small>{summary.progressPercent === null ? "Progress not recorded" : `${formatWorksPercent(summary.progressPercent)} progress`} · {summary.remaining} remaining</small></div><button type="button" className={s.primary} disabled={!!busy} onClick={openAdd}><Plus size={18} />Add task</button></div>}
          </> : <div className={s.empty}><strong>No {mode === "flats" ? "flats" : "communal areas"} configured</strong>Works uses the building&apos;s existing location register. Configure the locations before adding tasks.</div>}
        </div>
      </div>
      {!snapshot.canWrite && <p className={s.coverage}>Progress updates are currently unavailable in this workspace.</p>}
    </>}
    {pickerOpen && snapshot && <Sheet title={mode === "flats" ? "Choose a flat" : "Choose an area"} buildingName={buildingName} onClose={() => setPickerOpen(false)}><div className={s.dialogBody}><LocationPicker snapshot={snapshot} mode={mode} selected={location} onSelect={selectLocation} inDialog /></div></Sheet>}
    {adding && snapshot && location && <AddTask snapshot={snapshot} mode={mode} location={location} buildingName={buildingName} busy={!!busy} failure={failure} onClose={() => { setAdding(false); setFailure(null); }} onRetry={retry} onSubmit={(title, requiredForBc, locationIds) => void execute({ ...commandBase(), action: "add", title, requiredForBc, locationIds })} />}
  </section>;
}
