-- Explicit review conflicts are HTTP 409 business outcomes, not PostgreSQL
-- serialization failures. PostgREST retries SQLSTATE 40001 transactions, so
-- these deliberate rejections must use its PT409 custom HTTP status instead.
-- https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b
-- Preserve the existing function bodies, OIDs, ACLs, owner and search_path.
-- Only the four previously installed explicit conflict codes are changed.
do $migration$
declare
 target record;
 function_oid oid;
 definition text;
 original_acl aclitem[];
 original_config text[];
 original_owner oid;
 original_security boolean;
 old_code text := 'using errcode=''40001''';
 new_code text := 'using errcode=''PT409''';
 old_count integer;
 new_count integer;
begin
 for target in select * from (values
  ('public.works_import_plan(uuid,uuid,jsonb)',1),
  ('public.works_import_apply(uuid,uuid,uuid,text,text)',2),
  ('public.works_import_reverse(uuid,uuid,uuid,text)',1)
 ) as functions(signature,expected_count) loop
  function_oid := to_regprocedure(target.signature)::oid;
  if function_oid is null then raise exception 'Expected Works import function is missing: %',target.signature; end if;
  select pg_get_functiondef(p.oid),p.proacl,p.proconfig,p.proowner,p.prosecdef
   into definition,original_acl,original_config,original_owner,original_security
   from pg_proc p where p.oid=function_oid;
  old_count := (length(definition)-length(replace(definition,old_code,'')))/length(old_code);
  new_count := (length(definition)-length(replace(definition,new_code,'')))/length(new_code);
  if old_count=target.expected_count and new_count=0 then
   execute replace(definition,old_code,new_code);
  elsif old_count=0 and new_count=target.expected_count then
   null; -- Safe verification/replay after this exact correction.
  else
   raise exception 'Unexpected conflict-code definition for %: found % old and % new, expected %',target.signature,old_count,new_count,target.expected_count;
  end if;
  if to_regprocedure(target.signature)::oid is distinct from function_oid
   or exists(select 1 from pg_proc p where p.oid=function_oid and
    (p.proacl is distinct from original_acl or p.proconfig is distinct from original_config
     or p.proowner is distinct from original_owner or p.prosecdef is distinct from original_security)) then
   raise exception 'Works function identity, access or configuration changed unexpectedly: %',target.signature;
  end if;
 end loop;
end
$migration$;
