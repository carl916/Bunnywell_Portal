-- Percentage Works is additive and independent of Snags, Sales and audit_events.
-- Only the scoped RPCs below are exposed to authenticated users. Detailed events
-- and completion evidence never appear in generic portal audit/read feeds.

create table public.works_tasks (
 id uuid primary key default gen_random_uuid(),
 building_id uuid not null references public.buildings(id),
 location_id text not null,
 source_namespace text not null default 'portal',
 task_key text not null,
 group_key text,
 title text not null check (length(btrim(title)) between 1 and 300 and title !~ E'[\\n\\r]'),
 applicability text not null default 'applicable' check (applicability in ('applicable','not_applicable','unconfirmed')),
 progress_percent smallint check (progress_percent in (0,25,50,75,100)),
 progress_knowledge text not null default 'recorded' check (progress_knowledge in ('recorded','unfinished_unknown','unconfirmed','not_applicable')),
 percentage_basis text not null default 'live' check (percentage_basis in ('live','reported_progress','legacy_complete','none')),
 bc_classification text not null default 'not_required' check (bc_classification in ('required','not_required','review')),
 revision bigint not null default 1 check (revision > 0),
 completion_evidence jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(building_id,source_namespace,task_key),
 check ((progress_knowledge='recorded' and applicability='applicable' and progress_percent is not null)
   or (progress_knowledge='unfinished_unknown' and applicability='applicable' and progress_percent is null)
   or (progress_knowledge='unconfirmed' and applicability in ('applicable','unconfirmed') and progress_percent is null)
   or (progress_knowledge='not_applicable' and applicability='not_applicable' and progress_percent is null)),
 check ((progress_percent=100 and coalesce(completion_evidence->>'kind','') in ('exact','inferred_window','known_by','unknown'))
   or (progress_percent is distinct from 100 and (completion_evidence='{}'::jsonb or completion_evidence->>'kind'='none')))
);
create index works_tasks_location on public.works_tasks(building_id,location_id);
create index works_tasks_title on public.works_tasks(building_id,location_id,lower(btrim(regexp_replace(title,'\s+',' ','g'))));

create table public.works_events (
 id uuid primary key default gen_random_uuid(),
 building_id uuid not null references public.buildings(id),
 task_id uuid not null references public.works_tasks(id),
 location_id text not null,
 kind text not null check (kind in ('addition','progress','metadata','scope','import','undo','import_reversal')),
 previous_percent smallint check(previous_percent in (0,25,50,75,100)),
 new_percent smallint check(new_percent in (0,25,50,75,100)),
 before_state jsonb,
 after_state jsonb not null,
 actor_id uuid not null references public.profiles(id),
 occurred_at timestamptz not null default clock_timestamp(),
 request_id uuid not null,
 task_revision bigint not null,
 reverses_event_id uuid references public.works_events(id),
 batch_id uuid,
 unique(building_id,request_id,task_id)
);
create unique index works_events_task_revision on public.works_events(task_id,task_revision desc);
create index works_events_building_time on public.works_events(building_id,occurred_at);

create table public.works_requests (
 building_id uuid not null references public.buildings(id), request_id uuid not null,
 actor_id uuid not null references public.profiles(id), request_payload jsonb not null,
 result jsonb not null, created_at timestamptz not null default clock_timestamp(),
 primary key(building_id,request_id)
);
create table public.works_location_baselines (
 building_id uuid not null references public.buildings(id), location_id text not null,
 state text not null check(state in ('awaiting','partial','confirmed')), batch_id uuid,
 primary key(building_id,location_id)
);
-- Reviewed historical aggregates retain source dates and comparison populations.
-- Raw sources and observations are stored by the separate import migration.
create table public.works_history_evidence (
 id uuid primary key default gen_random_uuid(), building_id uuid not null references public.buildings(id),
 batch_id uuid not null, source_namespace text not null, source_key text not null,
 observed_on date not null, location_id text not null, comparison_key text not null,
 basis text not null check(basis in ('task','group')), applicable integer not null check(applicable>=0),
 fully_complete integer not null check(fully_complete between 0 and applicable),
 recorded integer not null check(recorded between 0 and applicable),
 progress_sum integer not null check(progress_sum between 0 and recorded*100),
 bc_required boolean, comparable boolean not null default false, notes text,
 active boolean not null default true
);
create index works_history_building_date on public.works_history_evidence(building_id,observed_on) where active;

alter table public.works_tasks enable row level security;
alter table public.works_events enable row level security;
alter table public.works_requests enable row level security;
alter table public.works_location_baselines enable row level security;
alter table public.works_history_evidence enable row level security;
revoke all on public.works_tasks,public.works_events,public.works_requests,public.works_location_baselines,public.works_history_evidence from public,anon,authenticated;
grant select,insert,update,delete on public.works_tasks,public.works_requests,public.works_location_baselines,public.works_history_evidence to service_role;
grant select,insert on public.works_events to service_role;

create function public.works_can_access(p_building uuid,p_import boolean default false) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.id=auth.uid() and p.active
  and exists(select 1 from public.buildings b where b.id=p_building)
  and (p.role in ('admin','developer') or (not p_import and public.can_access_building(p_building)
   and ((p.role='contractor' and exists(select 1 from public.building_organisations bo
     where bo.building_id=p_building and bo.organisation_id=p.organisation_id and bo.active and bo.role_on_project='main_contractor'))
    or (p.role='developer_representative' and (
     exists(select 1 from public.user_building_access uba where uba.user_id=p.id and uba.building_id=p_building)
     or exists(select 1 from public.building_organisations bo where bo.building_id=p_building
      and bo.organisation_id=p.organisation_id and bo.active and bo.role_on_project='developer_representative')))))));
$$;
revoke all on function public.works_can_access(uuid,boolean) from public,anon;
grant execute on function public.works_can_access(uuid,boolean) to authenticated,service_role;

create function public.works_valid_location(p_building uuid,p_location text) returns boolean
language sql stable security definer set search_path='' as $$
 select case
 when p_location='shared:'||p_building::text then exists(select 1 from public.buildings where id=p_building)
 when p_location ~ '^flat:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then exists(select 1 from public.units where id=substring(p_location from 6)::uuid and building_id=p_building)
 when p_location ~ '^floor:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then exists(select 1 from public.building_floors where id=substring(p_location from 7)::uuid and building_id=p_building)
 else false end;
$$;
revoke all on function public.works_valid_location(uuid,text) from public,anon,authenticated;
grant execute on function public.works_valid_location(uuid,text) to service_role;

create function public.works_location_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not public.works_valid_location(new.building_id,new.location_id) then raise exception 'Works location does not belong to this building.' using errcode='23514'; end if;
 if tg_table_name='works_tasks' and tg_op='UPDATE' then
  if new.id<>old.id or new.building_id<>old.building_id or new.location_id<>old.location_id or new.task_key<>old.task_key or new.source_namespace<>old.source_namespace then
   raise exception 'Stable Works identity cannot be changed.' using errcode='23514';
  end if;
 end if;
 return new;
end;
$$;
revoke all on function public.works_location_guard() from public,anon,authenticated;
create trigger works_task_location_guard before insert or update on public.works_tasks for each row execute function public.works_location_guard();
create trigger works_baseline_location_guard before insert or update on public.works_location_baselines for each row execute function public.works_location_guard();
create trigger works_history_location_guard before insert or update on public.works_history_evidence for each row execute function public.works_location_guard();

create function public.works_task_projection(p_task public.works_tasks) returns jsonb language sql immutable set search_path='' as $$
 select to_jsonb(p_task)-array['completion_evidence','percentage_basis','created_at','updated_at'];
$$;
revoke all on function public.works_task_projection(public.works_tasks) from public,anon,authenticated;
grant execute on function public.works_task_projection(public.works_tasks) to service_role;

create function public.workspace_works_operation(p_building uuid,p_request uuid,p_action text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); old_task public.works_tasks; new_task public.works_tasks; original public.works_events;
 receipt public.works_requests; result jsonb; event_id uuid; payload jsonb:=jsonb_build_object('action',p_action,'payload',p_payload);
 target uuid; next_value smallint; loc text; task_title text; locations jsonb; ids text[]; made integer:=0; skipped integer:=0; now_at timestamptz:=clock_timestamp();
begin
 if not public.works_can_access(p_building) then raise exception 'Works is unavailable for this building and role.' using errcode='42501'; end if;
 if p_request is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Valid request and fields required.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('works:'||p_building::text,0));
 now_at:=clock_timestamp();
 select * into receipt from public.works_requests where building_id=p_building and request_id=p_request;
 if found then
  if receipt.actor_id<>actor or receipt.request_payload<>payload then raise exception 'Submission reference was already used for different fields.' using errcode='22023'; end if;
  return receipt.result;
 end if;
 if p_action='add' then
  task_title:=btrim(regexp_replace(p_payload->>'title','\s+',' ','g')); locations:=p_payload->'locationIds';
  if task_title is null or length(task_title) not between 1 and 300 or (p_payload->>'title') ~ E'[\\n\\r]' or jsonb_typeof(locations)<>'array' or jsonb_array_length(locations) not between 1 and 1000 or jsonb_typeof(p_payload->'requiredForBc')<>'boolean' then raise exception 'Enter one line and choose 1–1000 locations.' using errcode='22023'; end if;
  select array_agg(distinct value order by value) into ids from jsonb_array_elements_text(locations);
  if cardinality(ids)<>jsonb_array_length(locations) then raise exception 'Choose each location once.' using errcode='22023'; end if;
  foreach loc in array ids loop
   if not public.works_valid_location(p_building,loc) then raise exception 'Location is outside this building.' using errcode='42501'; end if;
  end loop;
  foreach loc in array ids loop
   if exists(select 1 from public.works_tasks t where t.building_id=p_building and t.location_id=loc and lower(btrim(regexp_replace(t.title,'\s+',' ','g')))=lower(task_title)) then skipped:=skipped+1; continue; end if;
   target:=gen_random_uuid();
   insert into public.works_tasks(id,building_id,location_id,task_key,title,progress_percent,bc_classification)
   values(target,p_building,loc,target::text,task_title,0,case when (p_payload->>'requiredForBc')::boolean then 'required' else 'not_required' end) returning * into new_task;
   insert into public.works_events(building_id,task_id,location_id,kind,new_percent,after_state,actor_id,request_id,task_revision,occurred_at)
   values(p_building,target,loc,'addition',0,to_jsonb(new_task),actor,p_request,new_task.revision,now_at);
   insert into public.works_location_baselines(building_id,location_id,state) values(p_building,loc,'partial') on conflict do nothing;
   made:=made+1;
  end loop;
  result:=jsonb_build_object('ok',true,'created',made,'skipped',skipped);
 elsif p_action in ('progress','undo') then
  target:=(p_payload->>'taskId')::uuid;
  select * into old_task from public.works_tasks where id=target and building_id=p_building for update;
  if not found then raise exception 'Task unavailable in this building.' using errcode='42501'; end if;
  if p_payload->>'expectedRevision' is null or (p_payload->>'expectedRevision')::bigint<>old_task.revision then
   return jsonb_build_object('ok',false,'conflict',true,'task',public.works_task_projection(old_task),'message','This task changed. Review the latest progress before saving again.');
  end if;
  if old_task.applicability<>'applicable' then raise exception 'Task applicability requires reviewed import correction.' using errcode='22023'; end if;
  if p_action='progress' then
   if p_payload->>'progressPercent' is null or p_payload->>'progressPercent' not in ('0','25','50','75','100') then raise exception 'Choose 0, 25, 50, 75 or 100 percent.' using errcode='22023'; end if;
   next_value:=(p_payload->>'progressPercent')::smallint;
   if next_value is not distinct from old_task.progress_percent then
    result:=jsonb_build_object('ok',true,'noop',true,'task',public.works_task_projection(old_task));
    insert into public.works_requests(building_id,request_id,actor_id,request_payload,result) values(p_building,p_request,actor,payload,result);
    return result;
   end if;
   update public.works_tasks set progress_percent=next_value,progress_knowledge='recorded',percentage_basis='live',
    completion_evidence=case when next_value=100 then jsonb_build_object('kind','exact','completed_at',now_at,'actor_id',actor,'basis','live') else '{}'::jsonb end,
    revision=revision+1,updated_at=now_at where id=target returning * into new_task;
  else
   select * into original from public.works_events where id=(p_payload->>'eventId')::uuid and task_id=target and building_id=p_building and kind='progress' and actor_id=actor;
   if not found then raise exception 'That progress update cannot be undone by this account.' using errcode='42501'; end if;
   if original.task_revision<>old_task.revision or exists(select 1 from public.works_events where reverses_event_id=original.id) then
    return jsonb_build_object('ok',false,'conflict',true,'task',public.works_task_projection(old_task),'message','A later change prevents Undo. The current progress has been kept.');
   end if;
   update public.works_tasks set progress_percent=(original.before_state->>'progress_percent')::smallint,
    progress_knowledge=original.before_state->>'progress_knowledge',percentage_basis=original.before_state->>'percentage_basis',
    completion_evidence=original.before_state->'completion_evidence',revision=revision+1,updated_at=now_at
    where id=target returning * into new_task;
  end if;
  event_id:=gen_random_uuid();
  insert into public.works_events(id,building_id,task_id,location_id,kind,previous_percent,new_percent,before_state,after_state,actor_id,request_id,task_revision,reverses_event_id,occurred_at)
  values(event_id,p_building,target,new_task.location_id,case when p_action='undo' then 'undo' else 'progress' end,old_task.progress_percent,new_task.progress_percent,to_jsonb(old_task),to_jsonb(new_task),actor,p_request,new_task.revision,case when p_action='undo' then original.id end,now_at);
  result:=jsonb_build_object('ok',true,'task',public.works_task_projection(new_task),'eventId',event_id);
 else raise exception 'Unsupported Works operation.' using errcode='22023'; end if;
 insert into public.works_requests(building_id,request_id,actor_id,request_payload,result) values(p_building,p_request,actor,payload,result);
 return result;
end;
$$;
revoke all on function public.workspace_works_operation(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.workspace_works_operation(uuid,uuid,text,jsonb) to authenticated;

create function public.works_registry(p_building uuid)
returns table(location_id text,mode text,floor_id uuid)
language sql stable security definer set search_path='' as $$
 select 'flat:'||u.id::text,'flats'::text,f.id from public.units u
 left join lateral (select bf.id from public.building_floors bf where bf.building_id=u.building_id and lower(btrim(bf.name))=lower(btrim(u.floor)) order by bf.sort_order,bf.id limit 1) f on true
 where u.building_id=p_building
 union all select 'floor:'||f.id::text,'communal',f.id from public.building_floors f where f.building_id=p_building
 union all select 'shared:'||b.id::text,'communal',null::uuid from public.buildings b where b.id=p_building;
$$;
revoke all on function public.works_registry(uuid) from public,anon,authenticated;
grant execute on function public.works_registry(uuid) to service_role;

create function public.works_report_history(p_building uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 with registry as (select * from public.works_registry(p_building)),
 scopes as (
  select m.mode,f.floor_id,b.bc_only from (values ('flats'::text),('communal'::text)) m(mode)
  cross join (select null::uuid as floor_id union all select id from public.building_floors where building_id=p_building) f
  cross join (values (false),(true)) b(bc_only)
 ),
 days as (select distinct (occurred_at at time zone 'Europe/London')::date as day from public.works_events where building_id=p_building and kind in ('addition','progress','undo','metadata','scope','import_reversal')),
 states as (
  select d.day,e.task_id,e.location_id,e.after_state as state from days d
  cross join lateral (select distinct on (task_id) task_id,location_id,after_state from public.works_events
    where building_id=p_building and occurred_at < ((d.day+1)::timestamp at time zone 'Europe/London')
    order by task_id,task_revision desc,occurred_at desc,id desc) e
 ),
 live_counts as (
  select d.day,s.mode,s.floor_id,s.bc_only,
   count(*) filter(where x.state->>'applicability'='applicable') as applicable,
   count(*) filter(where x.state->>'applicability'='applicable' and x.state->>'progress_percent'='100') as complete,
   count(*) filter(where x.state->>'applicability'='applicable' and x.state->>'percentage_basis' in ('live','reported_progress') and x.state->>'progress_percent' is not null) as recorded,
   avg((x.state->>'progress_percent')::numeric) filter(where x.state->>'applicability'='applicable' and x.state->>'percentage_basis' in ('live','reported_progress')) as progress,
   md5(coalesce(string_agg(case when x.state->>'applicability'='applicable' then x.task_id::text||':'||coalesce(x.state->>'group_key','')||':'||coalesce(x.state->>'bc_classification','') end,',' order by x.task_id),'')) as population
  from days d cross join scopes s
  left join (states st join registry r on r.location_id=st.location_id) x
    on x.day=d.day and x.mode=s.mode and (s.floor_id is null or x.floor_id=s.floor_id)
    and (not s.bc_only or x.state->>'bc_classification'='required')
  group by d.day,s.mode,s.floor_id,s.bc_only
 ),
 movements as (
  select (e.occurred_at at time zone 'Europe/London')::date as day,s.mode,s.floor_id,s.bc_only,
   count(*) filter(where e.kind='addition') as additions,
   count(*) filter(where e.kind='progress' and e.new_percent=100 and e.previous_percent is distinct from 100 and not exists(select 1 from public.works_events undo where undo.reverses_event_id=e.id)) as completions,
   count(*) filter(where e.kind='progress' and e.previous_percent=100 and e.new_percent is distinct from 100 and not exists(select 1 from public.works_events undo where undo.reverses_event_id=e.id)) as reopenings,
   count(*) filter(where e.kind in ('undo','import_reversal')) as corrections,
   count(*) filter(where e.kind in ('metadata','scope','import')) as adjustments
  from public.works_events e join registry r on r.location_id=e.location_id
  join scopes s on s.mode=r.mode and (s.floor_id is null or s.floor_id=r.floor_id) and (not s.bc_only or e.after_state->>'bc_classification'='required')
  where e.building_id=p_building group by day,s.mode,s.floor_id,s.bc_only
 ),
 live as (
  select c.day,c.mode,c.floor_id,c.bc_only,jsonb_build_object('date',c.day,'mode',c.mode,'floorId',c.floor_id,'bcOnly',c.bc_only,
   'progressPercent',c.progress,'recorded',c.recorded,'applicable',c.applicable,'fullyComplete',c.complete,'remaining',c.applicable-c.complete,
   'completions',coalesce(m.completions,0),'additions',coalesce(m.additions,0),'reopenings',coalesce(m.reopenings,0),
   'corrections',coalesce(m.corrections,0),'scopeAdjustments',coalesce(m.adjustments,0),'comparabilityKey','live-task-v1:'||c.population,'basis','live',
   'coverageNote','Observed percentages only; imported binary completion counts are excluded from percentage history.') as point
  from live_counts c left join movements m on m.day=c.day and m.mode=c.mode and m.floor_id is not distinct from c.floor_id and m.bc_only=c.bc_only
  where c.applicable>0 or coalesce(m.corrections,0)+coalesce(m.adjustments,0)>0
 ),
 historical as (
  select h.observed_on as day,s.mode,s.floor_id,s.bc_only,
   jsonb_build_object('date',h.observed_on,'mode',s.mode,'floorId',s.floor_id,'bcOnly',s.bc_only,
    'progressPercent',case when sum(h.recorded)>0 then sum(h.progress_sum)::numeric/sum(h.recorded) end,
    'recorded',sum(h.recorded),'applicable',sum(h.applicable),'fullyComplete',sum(h.fully_complete),'remaining',sum(h.applicable)-sum(h.fully_complete),
    'completions',0,'additions',0,'reopenings',0,'corrections',0,'scopeAdjustments',0,
    'comparabilityKey',h.source_namespace||':'||h.basis||':'||md5(string_agg(h.location_id||':'||h.comparison_key,',' order by h.location_id,h.comparison_key)),
    'basis',case when h.basis='group' then 'group' when sum(h.recorded)>0 then 'reported' else 'binary' end,
    'coverageNote',case when h.basis='group' then 'Reviewed comparable work groups; not a count of current detailed tasks.' when sum(h.recorded)=0 then 'Binary reports establish counts only. No percentage has been inferred.' else 'Reviewed percentage observations with recorded coverage.' end) as point
  from public.works_history_evidence h join registry r on r.location_id=h.location_id
  join scopes s on s.mode=r.mode and (s.floor_id is null or s.floor_id=r.floor_id) and (not s.bc_only or h.bc_required=true)
  where h.building_id=p_building and h.active and h.comparable
  group by h.observed_on,h.source_namespace,h.source_key,h.basis,s.mode,s.floor_id,s.bc_only
 )
 select coalesce(jsonb_agg(point order by day,mode,floor_id,bc_only),'[]'::jsonb) from (select * from live union all select * from historical) p;
$$;
revoke all on function public.works_report_history(uuid) from public,anon,authenticated;
grant execute on function public.works_report_history(uuid) to service_role;

create function public.workspace_works_snapshot(p_building uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not public.works_can_access(p_building) then raise exception 'Works is unavailable for this building and role.' using errcode='42501'; end if;
 return jsonb_build_object(
  'buildingId',p_building,'canImport',public.works_can_access(p_building,true),
  'units',coalesce((select jsonb_agg(jsonb_build_object('id',id,'building_id',building_id,'unit_number',unit_number,'floor',floor)) from public.units where building_id=p_building),'[]'::jsonb),
  'floors',coalesce((select jsonb_agg(jsonb_build_object('id',id,'building_id',building_id,'name',name,'sort_order',sort_order) order by sort_order,id) from public.building_floors where building_id=p_building),'[]'::jsonb),
  'baselines',coalesce((select jsonb_agg(jsonb_build_object('location_id',location_id,'state',state)) from public.works_location_baselines where building_id=p_building),'[]'::jsonb),
  'tasks',coalesce((select jsonb_agg(public.works_task_projection(t) order by t.created_at,t.id) from public.works_tasks t where t.building_id=p_building),'[]'::jsonb),
  'history',public.works_report_history(p_building));
end;
$$;
revoke all on function public.workspace_works_snapshot(uuid) from public,anon,service_role;
grant execute on function public.workspace_works_snapshot(uuid) to authenticated;
