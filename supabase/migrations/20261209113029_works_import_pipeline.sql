-- Works import pipeline. Additive; no business seed, unit creation or notifications.
-- All RPCs are service-only. The Next endpoint validates exact packet bytes and
-- derives p_actor from the verified token before using the scoped transport.
create table public.works_import_test_scopes (
 building_id uuid primary key references public.buildings(id),
 fixture_ref text not null check (length(btrim(fixture_ref)) > 2),
 registered_at timestamptz not null default now()
);
create table public.works_import_plans (
 id uuid primary key default gen_random_uuid(), building_id uuid not null references public.buildings(id),
 actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
 environment text not null, source_namespace text not null, packet_id text not null,
 packet_digest text not null check(packet_digest ~ '^[a-f0-9]{64}$'),
 plan_digest text not null check(plan_digest ~ '^[a-f0-9]{64}$'),
 expected_target_revision text not null, payload jsonb not null,
 unique(building_id,plan_digest)
);
create table public.works_import_batches (
 id uuid primary key default gen_random_uuid(), plan_id uuid not null unique references public.works_import_plans(id),
 building_id uuid not null references public.buildings(id), source_namespace text not null, packet_id text not null,
 packet_digest text not null, actor_id uuid not null references public.profiles(id), applied_at timestamptz not null default clock_timestamp(), sequence bigint generated always as identity,
 decision_ref text not null, receipt jsonb not null,
 unique(building_id,source_namespace,packet_id)
);
create table public.works_import_reversals (
 id uuid primary key default gen_random_uuid(), batch_id uuid not null unique references public.works_import_batches(id),
 building_id uuid not null references public.buildings(id), actor_id uuid not null references public.profiles(id),
 reversed_at timestamptz not null default now(), decision_ref text not null, receipt jsonb not null
);
create table public.works_import_records (
 id uuid primary key default gen_random_uuid(), building_id uuid not null references public.buildings(id),
 source_namespace text not null, record_type text not null check(record_type in ('locations','groups','sources','observations','coverage','mappings')),
 record_key text not null, digest text not null, data jsonb not null,
 batch_id uuid not null references public.works_import_batches(id), created_at timestamptz not null default now(),
 previous_record_id uuid references public.works_import_records(id), decision_ref text,
 unique(batch_id,record_type,record_key)
);
create index works_import_record_identity on public.works_import_records(building_id,source_namespace,record_type,record_key,created_at desc);
create table public.works_import_effects (
 id uuid primary key default gen_random_uuid(), batch_id uuid not null references public.works_import_batches(id),
 building_id uuid not null references public.buildings(id), task_id uuid references public.works_tasks(id),
 location_id text, history_id uuid references public.works_history_evidence(id), kind text not null check(kind in ('task','baseline','evidence')), before_state jsonb, after_state jsonb not null
);

create function public.works_import_immutable() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin raise exception 'Works import evidence is immutable; append a reviewed correction or reversal'; end $$;
do $$ declare n text; begin
 foreach n in array array['works_import_plans','works_import_batches','works_import_reversals','works_import_records','works_import_effects'] loop
  execute format('create trigger works_import_immutable before update or delete on public.%I for each row execute function public.works_import_immutable()',n);
 end loop;
 foreach n in array array['works_import_test_scopes','works_import_plans','works_import_batches','works_import_reversals','works_import_records','works_import_effects'] loop
  execute format('alter table public.%I enable row level security',n);
  execute format('revoke all on public.%I from public, anon, authenticated',n);
  execute format('grant select,insert on public.%I to service_role',n);
 end loop;
end $$;

create function public.works_import_actor_access(p_actor uuid,p_building uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not exists(select 1 from profiles where id=p_actor and active=true and role::text in ('admin','developer'))
 or not exists(select 1 from buildings where id=p_building) then raise exception 'Works import access denied'; end if;
end $$;
create function public.works_import_target_revision(p_building uuid) returns text
language sql stable security definer set search_path=public,pg_temp as $$
 select md5(jsonb_build_object(
  'tasks',coalesce((select jsonb_agg(jsonb_build_array(id,revision) order by id) from works_tasks where building_id=p_building),'[]'::jsonb),
  'baselines',coalesce((select jsonb_agg(to_jsonb(b) order by location_id) from works_location_baselines b where building_id=p_building),'[]'::jsonb),
  'units',coalesce((select jsonb_agg(jsonb_build_array(id,unit_number,floor) order by id) from units where building_id=p_building),'[]'::jsonb),
  'floors',coalesce((select jsonb_agg(jsonb_build_array(id,name,sort_order) order by id) from building_floors where building_id=p_building),'[]'::jsonb),
  'batches',coalesce((select jsonb_agg(id order by id) from works_import_batches where building_id=p_building),'[]'::jsonb),
  'reversals',coalesce((select jsonb_agg(id order by id) from works_import_reversals where building_id=p_building),'[]'::jsonb)
 )::text)
$$;
create function public.works_import_context(p_actor uuid,p_building uuid,p_environment text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 perform public.works_import_actor_access(p_actor,p_building);
 perform pg_advisory_xact_lock(hashtextextended('works:'||p_building::text,0));
 result:=jsonb_build_object(
 'building_id',p_building,'environment',p_environment,'target_revision',public.works_import_target_revision(p_building),
 'fixture_permitted',exists(select 1 from works_import_test_scopes where building_id=p_building),
 'history_evidence',coalesce((select jsonb_agg(to_jsonb(h)) from works_history_evidence h where h.building_id=p_building and h.active),'[]'::jsonb),
 'tasks',coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from works_tasks t where building_id=p_building),'[]'::jsonb),
 'baselines',coalesce((select jsonb_agg(to_jsonb(t) order by t.location_id) from works_location_baselines t where building_id=p_building),'[]'::jsonb),
 'locations',(select jsonb_agg(x) from (
  select jsonb_build_object('id','flat:'||id::text,'type','flat','label',unit_number,'floor',floor) x from units where building_id=p_building
  union all select jsonb_build_object('id','floor:'||id::text,'type','communal_floor','label',name,'floor',name) from building_floors where building_id=p_building
  union all select jsonb_build_object('id','shared:'||p_building::text,'type','whole_building','label','Shared / whole building','floor',null)
 ) l),
 'records',coalesce((select jsonb_agg(to_jsonb(r)) from (
  select distinct on (source_namespace,record_type,record_key) r.* from works_import_records r
  where r.building_id=p_building and not exists(select 1 from works_import_reversals v where v.batch_id=r.batch_id)
  order by source_namespace,record_type,record_key,created_at desc,id desc
 ) r),'[]'::jsonb),
 'batches',coalesce((select jsonb_agg(jsonb_build_object('source_namespace',b.source_namespace,'packet_id',b.packet_id,'packet_digest',b.packet_digest,'receipt',b.receipt,'reversed',exists(select 1 from works_import_reversals r where r.batch_id=b.id))) from works_import_batches b where b.building_id=p_building),'[]'::jsonb)
 );
 return result;
end $$;
create function public.works_import_plan(p_actor uuid,p_building uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare plan public.works_import_plans; prior public.works_import_batches;
begin
 perform public.works_import_actor_access(p_actor,p_building);
 perform pg_advisory_xact_lock(hashtextextended('works:'||p_building::text,0));
 if (p_payload->>'valid')::boolean is distinct from true or p_payload->>'building_id'<>p_building::text then raise exception 'Invalid reviewed plan'; end if;
 if octet_length(p_payload::text)>8388608 then raise exception 'Import plan too large'; end if;
 if p_payload->>'environment' not in ('staging','integration') then raise exception 'Works import is enabled only for the authorised staging workflow'; end if;
 if coalesce((p_payload->>'fixture')::boolean,false) and not exists(select 1 from works_import_test_scopes where building_id=p_building) then raise exception 'Synthetic import requires an isolated fixture scope'; end if;
 if not coalesce((p_payload->>'fixture')::boolean,false) and exists(select 1 from works_import_test_scopes where building_id=p_building) then raise exception 'Registered synthetic scope cannot receive a business import'; end if;
 select * into prior from works_import_batches where building_id=p_building and source_namespace=p_payload->>'source_namespace' and packet_id=p_payload->>'packet_id';
 if found then
  if prior.packet_digest<>p_payload->>'packet_digest' then raise exception 'Packet ID reused with changed content'; end if;
  if prior.receipt->>'mapping_digest' is distinct from p_payload->>'mapping_digest' then raise exception 'Repeated packet mapping differs from original reviewed mapping'; end if;
  if exists(select 1 from works_import_reversals where batch_id=prior.id) then raise exception 'Packet was reversed; use a new correction identity'; end if;
  return jsonb_build_object('repeat',true,'receipt',prior.receipt);
 end if;
 if public.works_import_target_revision(p_building)<>p_payload->>'expected_target_revision' then raise exception 'Target changed during dry run; create a fresh plan' using errcode='40001'; end if;
 insert into works_import_plans(building_id,actor_id,environment,source_namespace,packet_id,packet_digest,plan_digest,expected_target_revision,payload)
 values(p_building,p_actor,p_payload->>'environment',p_payload->>'source_namespace',p_payload->>'packet_id',p_payload->>'packet_digest',p_payload->>'plan_digest',p_payload->>'expected_target_revision',p_payload)
 on conflict(building_id,plan_digest) do nothing returning * into plan;
 if plan.id is null then select * into plan from works_import_plans where building_id=p_building and plan_digest=p_payload->>'plan_digest'; end if;
 return jsonb_build_object('plan_id',plan.id,'plan_digest',plan.plan_digest,'packet_digest',plan.packet_digest,'summary',p_payload->'summary','warnings',p_payload->'warnings','changes',p_payload->'changes','baseline_changes',p_payload->'baseline_changes','expected_target_revision',plan.expected_target_revision);
end $$;

create function public.works_import_apply(p_actor uuid,p_building uuid,p_plan uuid,p_digest text,p_decision_ref text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare plan public.works_import_plans; prior public.works_import_batches; batch uuid:=gen_random_uuid(); item jsonb; next jsonb; before jsonb; after jsonb; task public.works_tasks; baseline jsonb; receipt jsonb; prior_record uuid; event_kind text;
begin
 perform public.works_import_actor_access(p_actor,p_building);
 perform pg_advisory_xact_lock(hashtextextended('works:'||p_building::text,0));
 if length(btrim(coalesce(p_decision_ref,'')))<3 then raise exception 'A reviewed apply decision reference is required'; end if;
 select * into plan from works_import_plans where id=p_plan and building_id=p_building;
 if not found or plan.plan_digest<>p_digest then raise exception 'Exact reviewed plan/digest unavailable'; end if;
 select * into prior from works_import_batches where building_id=p_building and source_namespace=plan.source_namespace and packet_id=plan.packet_id;
 if found then
  if prior.packet_digest<>plan.packet_digest then raise exception 'Packet identity content conflict'; end if;
  if exists(select 1 from works_import_reversals where batch_id=prior.id) then raise exception 'Batch was reversed; use a new reviewed packet'; end if;
  return prior.receipt;
 end if;
 if public.works_import_target_revision(p_building)<>plan.expected_target_revision then raise exception 'Dry run is stale; target changed, including later live progress' using errcode='40001'; end if;
 if coalesce((plan.payload->>'fixture')::boolean,false) and not exists(select 1 from works_import_test_scopes where building_id=p_building) then raise exception 'Fixture scope is no longer registered'; end if;
 receipt:=jsonb_build_object('batch_id',batch,'plan_id',plan.id,'plan_digest',plan.plan_digest,'packet_id',plan.packet_id,'packet_digest',plan.packet_digest,'environment',plan.environment,'building_id',p_building,'actor_id',p_actor,'applied_at',now(),'decision_ref',p_decision_ref,'summary',plan.payload->'summary','resulting_locations',plan.payload->'resulting_locations','parser_version',plan.payload->>'parser_version','mapping_version',plan.payload->>'mapping_version','mapping_digest',plan.payload->>'mapping_digest');
 insert into works_import_batches(id,plan_id,building_id,source_namespace,packet_id,packet_digest,actor_id,decision_ref,receipt)
 values(batch,plan.id,p_building,plan.source_namespace,plan.packet_id,plan.packet_digest,p_actor,p_decision_ref,receipt);
 for item in select value from jsonb_array_elements(plan.payload->'changes') loop
  if item->>'action' in ('skip','history_only') then continue; end if;
  if item->>'action' not in ('create','change') then raise exception 'Unresolved import change'; end if;
  next:=item->'next';
  if not public.works_valid_location(p_building,next->>'location_id') then raise exception 'Import location no longer belongs to building'; end if;
  before:=null;
  if item->>'action'='create' then
   insert into works_tasks(building_id,location_id,source_namespace,task_key,group_key,title,applicability,progress_percent,progress_knowledge,bc_classification,completion_evidence,percentage_basis)
   values(p_building,next->>'location_id',next->>'source_namespace',next->>'task_key',next->>'group_key',next->>'title',next->>'applicability',(next->>'progress_percent')::smallint,next->>'progress_knowledge',next->>'bc_classification',next->'completion_evidence',next->>'percentage_basis') returning * into task;
  else
   if plan.payload->>'mode'<>'reconcile_current' or coalesce(plan.payload->>'correction_ref','')='' then raise exception 'Current changes require an explicit reconciliation decision'; end if;
   select * into task from works_tasks where building_id=p_building and source_namespace=plan.source_namespace and task_key=item->>'task_key' for update;
   if not found or task.revision<>(item->>'expected_revision')::bigint then raise exception 'Task changed since dry run' using errcode='40001'; end if;
   if task.location_id<>next->>'location_id' then raise exception 'Stable task cannot move location'; end if;
   before:=to_jsonb(task);
   update works_tasks set group_key=next->>'group_key',title=next->>'title',applicability=next->>'applicability',progress_percent=(next->>'progress_percent')::smallint,progress_knowledge=next->>'progress_knowledge',bc_classification=next->>'bc_classification',completion_evidence=next->'completion_evidence',percentage_basis=next->>'percentage_basis',revision=revision+1,updated_at=now() where id=task.id returning * into task;
  end if;
  after:=to_jsonb(task);
  event_kind:=case when before is null then 'import' when before->>'applicability' is distinct from after->>'applicability' or before->>'group_key' is distinct from after->>'group_key' then 'scope' when before->'progress_percent'=after->'progress_percent' and before->'completion_evidence'=after->'completion_evidence' and before->>'progress_knowledge'=after->>'progress_knowledge' and before->>'percentage_basis'=after->>'percentage_basis' then 'metadata' else 'import' end;
  insert into works_events(building_id,task_id,location_id,kind,previous_percent,new_percent,before_state,after_state,actor_id,request_id,task_revision,batch_id)
  values(p_building,task.id,task.location_id,event_kind,(before->>'progress_percent')::smallint,task.progress_percent,coalesce(before,'{}'::jsonb),after,p_actor,plan.id,task.revision,batch);
  insert into works_import_effects(batch_id,building_id,task_id,location_id,kind,before_state,after_state) values(batch,p_building,task.id,task.location_id,'task',before,after);
 end loop;
 for item in select value from jsonb_array_elements(plan.payload->'record_plans') loop
  if item->>'action'='skip' then continue; end if;
  if item->>'action' not in ('create','correct') then raise exception 'Unresolved evidence conflict'; end if;
  prior_record:=nullif(item->>'previous_record_id','')::uuid;
  if item->>'action'='correct' and (prior_record is null or coalesce(item->>'decision_ref','')='') then raise exception 'Evidence correction requires reviewed provenance'; end if;
  insert into works_import_records(building_id,source_namespace,record_type,record_key,digest,data,batch_id,previous_record_id,decision_ref)
  values(p_building,plan.source_namespace,item->>'record_type',item->>'record_key',item->>'digest',item->'data',batch,prior_record,item->>'decision_ref');
 end loop;
 for item in select value from jsonb_array_elements(coalesce(plan.payload->'replaced_evidence_ids','[]'::jsonb)) loop
  select to_jsonb(h) into before from works_history_evidence h where h.id=(item#>>'{}')::uuid and h.building_id=p_building and h.source_namespace=plan.source_namespace and h.active;
  if before is null then raise exception 'Historical comparison state changed since review'; end if;
  update works_history_evidence set active=false where id=(item#>>'{}')::uuid;
  insert into works_import_effects(batch_id,building_id,history_id,kind,before_state,after_state) values(batch,p_building,(item#>>'{}')::uuid,'evidence',before,jsonb_build_object('active',false));
 end loop;
 for item in select value from jsonb_array_elements(plan.payload->'evidence') loop
  -- Existing exact observations are retained once across repeat/backfill packets.
  if exists(select 1 from works_history_evidence h where h.building_id=p_building and h.source_namespace=plan.source_namespace and h.source_key=item->>'source_key' and h.location_id=item->>'location_id' and h.comparison_key=item->>'comparison_key' and h.basis=item->>'basis' and h.active) then continue; end if;
  insert into works_history_evidence(building_id,batch_id,source_namespace,source_key,observed_on,location_id,comparison_key,basis,applicable,fully_complete,recorded,progress_sum,bc_required,comparable,notes)
  values(p_building,batch,plan.source_namespace,item->>'source_key',(item->>'observed_on')::date,item->>'location_id',item->>'comparison_key',item->>'basis',(item->>'applicable')::int,(item->>'fully_complete')::int,(item->>'recorded')::int,(item->>'progress_sum')::int,(item->>'bc_required')::boolean,(item->>'comparable')::boolean,item->>'notes');
 end loop;
 for item in select value from jsonb_array_elements(plan.payload->'baseline_changes') loop
  if not public.works_valid_location(p_building,item->>'location_id') then raise exception 'Baseline location unavailable'; end if;
  select to_jsonb(b) into baseline from works_location_baselines b where building_id=p_building and location_id=item->>'location_id';
  insert into works_location_baselines(building_id,location_id,state,batch_id) values(p_building,item->>'location_id',item->>'state',batch)
  on conflict(building_id,location_id) do update set state=excluded.state,batch_id=excluded.batch_id;
  insert into works_import_effects(batch_id,building_id,location_id,kind,before_state,after_state) values(batch,p_building,item->>'location_id','baseline',baseline,jsonb_build_object('state',item->>'state','batch_id',batch));
 end loop;
 return receipt;
end $$;

create function public.works_import_reverse(p_actor uuid,p_building uuid,p_batch uuid,p_decision_ref text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare batch public.works_import_batches; existing public.works_import_reversals; effect public.works_import_effects; task public.works_tasks; next jsonb; before jsonb; reversal uuid:=gen_random_uuid(); receipt jsonb;
begin
 perform public.works_import_actor_access(p_actor,p_building);
 perform pg_advisory_xact_lock(hashtextextended('works:'||p_building::text,0));
 if length(btrim(coalesce(p_decision_ref,'')))<3 then raise exception 'A reviewed reversal decision reference is required'; end if;
 select * into batch from works_import_batches where id=p_batch and building_id=p_building;
 if not found then raise exception 'Import batch unavailable'; end if;
 select * into existing from works_import_reversals where batch_id=p_batch;
 if found then return existing.receipt; end if;
 -- Conservative dependency boundary: review/reverse newer batches first.
 if exists(select 1 from works_import_batches b where b.building_id=p_building and b.sequence>batch.sequence and not exists(select 1 from works_import_reversals r where r.batch_id=b.id)) then raise exception 'A later import batch depends on this building state; review/reverse it first'; end if;
 for effect in select * from works_import_effects where batch_id=p_batch and kind='task' loop
  select * into task from works_tasks where id=effect.task_id and building_id=p_building for update;
  if not found or task.revision<>(effect.after_state->>'revision')::bigint then raise exception 'Later live progress or correction prevents batch reversal' using errcode='40001'; end if;
 end loop;
 for effect in select * from works_import_effects where batch_id=p_batch and kind='task' loop
  select * into task from works_tasks where id=effect.task_id; before:=to_jsonb(task);
  next:=effect.before_state;
  if next is null then next:=jsonb_build_object('group_key',task.group_key,'title',task.title,'applicability','not_applicable','progress_percent',null,'progress_knowledge','not_applicable','bc_classification',task.bc_classification,'completion_evidence','{}'::jsonb,'percentage_basis','none'); end if;
  update works_tasks set group_key=next->>'group_key',title=next->>'title',applicability=next->>'applicability',progress_percent=(next->>'progress_percent')::smallint,progress_knowledge=next->>'progress_knowledge',bc_classification=next->>'bc_classification',completion_evidence=next->'completion_evidence',percentage_basis=next->>'percentage_basis',revision=revision+1,updated_at=now() where id=task.id returning * into task;
  insert into works_events(building_id,task_id,location_id,kind,previous_percent,new_percent,before_state,after_state,actor_id,request_id,task_revision,batch_id)
  values(p_building,task.id,task.location_id,'import_reversal',(before->>'progress_percent')::smallint,task.progress_percent,before,to_jsonb(task),p_actor,reversal,task.revision,batch.id);
 end loop;
 for effect in select * from works_import_effects where batch_id=p_batch and kind='baseline' loop
  if exists(select 1 from works_location_baselines where building_id=p_building and location_id=effect.location_id and batch_id<>p_batch) then raise exception 'Later coverage correction prevents reversal'; end if;
  update works_location_baselines set state=coalesce(effect.before_state->>'state','awaiting'),batch_id=(effect.before_state->>'batch_id')::uuid where building_id=p_building and location_id=effect.location_id;
 end loop;
 update works_history_evidence set active=false where batch_id=p_batch;
 for effect in select * from works_import_effects where batch_id=p_batch and kind='evidence' loop
  update works_history_evidence set active=true where id=effect.history_id and building_id=p_building;
 end loop;
 receipt:=jsonb_build_object('reversal_id',reversal,'batch_id',p_batch,'building_id',p_building,'actor_id',p_actor,'reversed_at',now(),'decision_ref',p_decision_ref,'original_receipt',batch.receipt,'preserved_raw_evidence',true);
 insert into works_import_reversals(id,batch_id,building_id,actor_id,decision_ref,receipt) values(reversal,p_batch,p_building,p_actor,p_decision_ref,receipt);
 return receipt;
end $$;

revoke all on function public.works_import_actor_access(uuid,uuid),public.works_import_target_revision(uuid),public.works_import_context(uuid,uuid,text),public.works_import_plan(uuid,uuid,jsonb),public.works_import_apply(uuid,uuid,uuid,text,text),public.works_import_reverse(uuid,uuid,uuid,text),public.works_import_immutable() from public,anon,authenticated;
grant execute on function public.works_import_context(uuid,uuid,text),public.works_import_plan(uuid,uuid,jsonb),public.works_import_apply(uuid,uuid,uuid,text,text),public.works_import_reverse(uuid,uuid,uuid,text) to service_role;
