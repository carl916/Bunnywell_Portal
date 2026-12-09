import { readFileSync, globSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export async function worksDatabase({ imports = false, importConflictResponse = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth to authenticated,service_role;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('role',current_setting('request.jwt.claim.role',true))$$;
    create table public.profiles(id uuid primary key, role text not null, organisation_id uuid, active boolean default true, email text, full_name text);
    create table public.buildings(id uuid primary key,name text);
    create table public.units(id uuid primary key,building_id uuid references public.buildings(id),unit_number text,floor text);
    create table public.building_floors(id uuid primary key,building_id uuid references public.buildings(id),name text,sort_order integer);
    create table public.user_building_access(user_id uuid,building_id uuid);
    create table public.building_organisations(building_id uuid,organisation_id uuid,role_on_project text,active boolean default true);
    create table public.audit_events(id uuid default gen_random_uuid(),summary text);
    create function public.can_access_building(p_building uuid) returns boolean language sql stable security definer set search_path=public as $$
      select exists(select 1 from profiles p where p.id=auth.uid() and p.active and (p.role in ('admin','developer') or
        exists(select 1 from user_building_access a where a.user_id=p.id and a.building_id=p_building) or
        exists(select 1 from building_organisations b where b.organisation_id=p.organisation_id and b.building_id=p_building and b.active)))
    $$;
  `);
  await db.exec(readFileSync(globSync('supabase/migrations/*_works_percentage_core.sql')[0], 'utf8'));
  if (imports) {
    await db.exec(readFileSync(globSync('supabase/migrations/*_works_import_pipeline.sql')[0], 'utf8'));
    if (importConflictResponse) for (const migration of globSync('supabase/migrations/*_works_import_conflict_response.sql').sort()) await db.exec(readFileSync(migration, 'utf8'));
  }
  const ids = Object.fromEntries(['building','otherBuilding','unit','secondUnit','otherUnit','ground','first','otherFloor','developer','contractor','representative','salesAgent','conveyancer','resident','legacyUser','supportingTrade','inactive','org','repOrg','tradeOrg'].map(key => [key, crypto.randomUUID()]));
  await db.query('insert into buildings values($1,$2),($3,$4)',[ids.building,'Synthetic Works',ids.otherBuilding,'Separate Synthetic Works']);
  await db.query("insert into building_floors values($1,$2,'Ground',0),($3,$2,'First',1),($4,$5,'Ground',0)",[ids.ground,ids.building,ids.first,ids.otherFloor,ids.otherBuilding]);
  await db.query("insert into units values($1,$2,'2','Ground'),($3,$2,'10','First'),($4,$5,'1','Ground')",[ids.unit,ids.building,ids.secondUnit,ids.otherUnit,ids.otherBuilding]);
  const roles={developer:'developer',contractor:'contractor',representative:'developer_representative',salesAgent:'sales_agent',conveyancer:'conveyancer',resident:'resident',legacyUser:'user',supportingTrade:'contractor',inactive:'developer'};
  for(const [key,role] of Object.entries(roles)) await db.query('insert into profiles(id,role,organisation_id,active,email,full_name) values($1,$2,$3,$4,$5,$6)',[ids[key],role,key==='contractor'?ids.org:key==='representative'?ids.repOrg:key==='supportingTrade'?ids.tradeOrg:null,key!=='inactive',key+'@example.invalid',key]);
  await db.query("insert into building_organisations values($1,$2,'main_contractor',true),($1,$3,'developer_representative',true),($1,$4,'supporting_trade',true)",[ids.building,ids.org,ids.repOrg,ids.tradeOrg]);
  await db.query('insert into user_building_access select id,$1 from profiles',[ids.building]);
  async function as(user='developer', role='authenticated') {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)",[ids[user]||user,role]);
    await db.exec('set role '+role);
  }
  async function rows(sql,args=[]) { await db.exec('reset role'); return (await db.query(sql,args)).rows; }
  async function command(action,payload,{user='developer',building=ids.building,request=crypto.randomUUID()}={}) {
    await as(user); return (await db.query('select public.workspace_works_operation($1,$2,$3,$4) as value',[building,request,action,payload])).rows[0].value;
  }
  async function snapshot({user='developer',building=ids.building}={}) {
    await as(user); return (await db.query('select public.workspace_works_snapshot($1) as value',[building])).rows[0].value;
  }
  async function add(title='Synthetic task', locations=[`flat:${ids.unit}`], bc=false, options={}) {
    return command('add',{title,requiredForBc:bc,locationIds:locations},options);
  }
  return {db,ids,as,rows,command,snapshot,add};
}
