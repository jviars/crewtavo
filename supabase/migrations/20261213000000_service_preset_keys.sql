-- Price list items a trade preset added are known by a stable key, not by their English name:
-- a business can rename one (and a Spanish starter price list can call it something else) without
-- the preset adding it again or a roof package losing it. Rows already in place are filled from the
-- preset names once; the trigger is for rows an older release still inserts by name while this
-- migration is being deployed. preset_key is null for a service no preset knows.

alter table public.services add column preset_key text;
alter table public.services add constraint services_preset_key_check
  check (preset_key is null or (length(preset_key) <= 160 and preset_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'));
comment on column public.services.preset_key is 'The trade preset service this row began as, as lowercase words joined by hyphens. Null for the business''s own items; kept when the row is renamed.';

create function private.preset_service_key_for_name(p_name text) returns text
language sql immutable set search_path = '' as $$
  select p.key
  from (values
    ('ac-tune-up', 'AC tune-up'),
    ('ada-stall-package', 'ADA stall package'),
    ('after-hours-call-fee', 'After-hours call fee'),
    ('architectural-shingle-roof', 'Architectural shingle roof'),
    ('arrows-and-stencils', 'Arrows and stencils'),
    ('asphalt-patch', 'Asphalt patch'),
    ('backflow-test', 'Backflow test'),
    ('bed-bug-treatment-per-room', 'Bed bug treatment, per room'),
    ('bed-care-plan', 'Bed care plan'),
    ('bed-edging', 'Bed edging'),
    ('bi-weekly-clean', 'Bi-weekly clean'),
    ('bi-weekly-mow', 'Bi-weekly mow'),
    ('bi-weekly-pool-service-plan', 'Bi-weekly pool service plan'),
    ('block-retaining-wall', 'Block retaining wall'),
    ('blower-motor-replacement', 'Blower motor replacement'),
    ('box-vent', 'Box vent'),
    ('building-permit', 'Building permit'),
    ('capacitor-replacement', 'Capacitor replacement'),
    ('caulking-tub-or-shower', 'Caulking, tub or shower'),
    ('ceiling-fan-install', 'Ceiling fan install'),
    ('central-ac-install-3-ton', 'Central AC install, 3 ton'),
    ('chimney-cricket', 'Chimney cricket'),
    ('chimney-flashing', 'Chimney flashing'),
    ('comfort-maintenance-plan', 'Comfort maintenance plan'),
    ('commercial-cleaning-per-visit', 'Commercial cleaning, per visit'),
    ('commercial-grounds-plan', 'Commercial grounds plan'),
    ('composite-deck', 'Composite deck'),
    ('concrete-flatwork', 'Concrete flatwork'),
    ('condensate-drain-cleaning', 'Condensate drain cleaning'),
    ('contactor-replacement', 'Contactor replacement'),
    ('core-aeration', 'Core aeration'),
    ('crosswalks-and-stop-bars', 'Crosswalks and stop bars'),
    ('curb-and-gutter', 'Curb and gutter'),
    ('deck-board-replacement', 'Deck board replacement'),
    ('decorative-rock-installed', 'Decorative rock, installed'),
    ('deep-clean', 'Deep clean'),
    ('designer-shingle-roof', 'Designer shingle roof'),
    ('door-repair-or-adjustment', 'Door repair or adjustment'),
    ('drain-cleaning-sink-or-tub', 'Drain cleaning, sink or tub'),
    ('drip-edge', 'Drip edge'),
    ('drywall-patch-up-to-1-ft', 'Drywall patch, up to 1 ft'),
    ('drywall-repair-larger-areas', 'Drywall repair, larger areas'),
    ('duct-cleaning', 'Duct cleaning'),
    ('ductless-mini-split-install-one-zone', 'Ductless mini-split install, one zone'),
    ('dumpster', 'Dumpster'),
    ('electrical-permit', 'Electrical permit'),
    ('ev-charger-install-level-2', 'EV charger install, Level 2'),
    ('fall-cleanup', 'Fall cleanup'),
    ('faucet-install', 'Faucet install'),
    ('faucet-replacement', 'Faucet replacement'),
    ('fence-or-gate-repair', 'Fence or gate repair'),
    ('fertilizer-application', 'Fertilizer application'),
    ('filter-change', 'Filter change'),
    ('filter-cleaning', 'Filter cleaning'),
    ('floor-strip-and-wax', 'Floor strip and wax'),
    ('full-day-rate', 'Full-day rate'),
    ('furnace-tune-up', 'Furnace tune-up'),
    ('furniture-assembly', 'Furniture assembly'),
    ('garbage-disposal-install', 'Garbage disposal install'),
    ('gas-furnace-install-80k-btu', 'Gas furnace install, 80k BTU'),
    ('generator-inlet-and-interlock', 'Generator inlet and interlock'),
    ('gfci-outlet-install', 'GFCI outlet install'),
    ('grade-and-compact-stone-base', 'Grade and compact stone base'),
    ('gravel-surface', 'Gravel surface'),
    ('green-pool-cleanup', 'Green pool cleanup'),
    ('gutter-cleaning', 'Gutter cleaning'),
    ('gutter-guards', 'Gutter guards'),
    ('gutters-off-and-back-on', 'Gutters off and back on'),
    ('half-day-rate', 'Half-day rate'),
    ('heat-pump-install-3-ton', 'Heat pump install, 3 ton'),
    ('hedge-and-shrub-trimming', 'Hedge and shrub trimming'),
    ('holiday-light-install-and-takedown', 'Holiday light install and takedown'),
    ('home-electrical-safety-inspection', 'Home electrical safety inspection'),
    ('hot-mix-asphalt-surface', 'Hot-mix asphalt surface'),
    ('hot-pour-crack-seal', 'Hot-pour crack seal'),
    ('hourly-cleaning-per-cleaner', 'Hourly cleaning, per cleaner'),
    ('house-power-wash', 'House power wash'),
    ('hydro-jetting', 'Hydro jetting'),
    ('ice-and-water-shield', 'Ice and water shield'),
    ('initial-treatment', 'Initial treatment'),
    ('inside-cabinets', 'Inside cabinets'),
    ('inside-fridge', 'Inside fridge'),
    ('inside-oven', 'Inside oven'),
    ('interior-door-install', 'Interior door install'),
    ('interior-painting', 'Interior painting'),
    ('interior-windows', 'Interior windows'),
    ('irrigation-start-up', 'Irrigation start-up'),
    ('irrigation-winterization', 'Irrigation winterization'),
    ('irrigation-zone-install', 'Irrigation zone install'),
    ('labor', 'Labor'),
    ('labor-per-person', 'Labor, per person'),
    ('landscape-design-plan', 'Landscape design plan'),
    ('laundry-per-load', 'Laundry, per load'),
    ('leaf-cleanup', 'Leaf cleanup'),
    ('leak-detection', 'Leak detection'),
    ('light-fixture-install', 'Light fixture install'),
    ('light-fixture-swap', 'Light fixture swap'),
    ('line-striping', 'Line striping'),
    ('liquid-termite-treatment', 'Liquid termite treatment'),
    ('low-slope-section', 'Low-slope section'),
    ('main-sewer-line-cleaning', 'Main sewer line cleaning'),
    ('main-water-line-replacement', 'Main water line replacement'),
    ('materials-at-cost', 'Materials at cost'),
    ('mill-and-overlay-2-inch', 'Mill and overlay 2 inch'),
    ('minimum-charge', 'Minimum charge'),
    ('mobilization-and-trucking', 'Mobilization and trucking'),
    ('monthly-clean', 'Monthly clean'),
    ('monthly-pest-plan', 'Monthly pest plan'),
    ('mosquito-yard-treatment', 'Mosquito yard treatment'),
    ('move-in-or-move-out-clean', 'Move-in or move-out clean'),
    ('mulch-install', 'Mulch install'),
    ('mulch-installed', 'Mulch, installed'),
    ('new-20-amp-circuit', 'New 20-amp circuit'),
    ('new-duct-run', 'New duct run'),
    ('new-skylight', 'New skylight'),
    ('office-cleaning-plan', 'Office cleaning plan'),
    ('one-time-pest-treatment', 'One-time pest treatment'),
    ('one-time-pool-cleaning', 'One-time pool cleaning'),
    ('outlet-or-switch-replacement', 'Outlet or switch replacement'),
    ('overseeding', 'Overseeding'),
    ('panel-upgrade-200-amp', 'Panel upgrade, 200 amp'),
    ('paver-patio', 'Paver patio'),
    ('perennial-1-gal-planted', 'Perennial, 1 gal, planted'),
    ('pipe-boot', 'Pipe boot'),
    ('pipe-leak-repair', 'Pipe leak repair'),
    ('plumbing-permit', 'Plumbing permit'),
    ('pool-closing', 'Pool closing'),
    ('pool-heater-install', 'Pool heater install'),
    ('pool-opening', 'Pool opening'),
    ('post-construction-clean', 'Post-construction clean'),
    ('power-vent', 'Power vent'),
    ('pump-motor-replacement', 'Pump motor replacement'),
    ('quarterly-pest-plan', 'Quarterly pest plan'),
    ('recessed-light-install', 'Recessed light install'),
    ('reflash-a-skylight', 'Reflash a skylight'),
    ('refrigerant-recharge', 'Refrigerant recharge'),
    ('remove-and-haul-existing-asphalt', 'Remove and haul existing asphalt'),
    ('replacement-window', 'Replacement window'),
    ('ridge-cap', 'Ridge cap'),
    ('ridge-vent', 'Ridge vent'),
    ('rodent-bait-station', 'Rodent bait station'),
    ('rodent-exclusion', 'Rodent exclusion'),
    ('roof-repair', 'Roof repair'),
    ('rotten-decking', 'Rotten decking'),
    ('salt-application', 'Salt application'),
    ('salt-cell-cleaning', 'Salt cell cleaning'),
    ('satellite-dish-off-and-back', 'Satellite dish off and back'),
    ('sealcoat', 'Sealcoat'),
    ('seamless-gutters', 'Seamless gutters'),
    ('service-call', 'Service call'),
    ('service-call-and-diagnostic', 'Service call and diagnostic'),
    ('sewer-camera-inspection', 'Sewer camera inspection'),
    ('shade-tree-planted', 'Shade tree, planted'),
    ('shelves-rods-or-pictures-hung', 'Shelves, rods or pictures hung'),
    ('shock-treatment', 'Shock treatment'),
    ('shrub-3-gal-planted', 'Shrub, 3 gal, planted'),
    ('shrub-and-hedge-trimming', 'Shrub and hedge trimming'),
    ('shut-off-valve-replacement', 'Shut-off valve replacement'),
    ('smart-thermostat-install', 'Smart thermostat install'),
    ('smoke-and-co-detector-install', 'Smoke and CO detector install'),
    ('snow-plowing', 'Snow plowing'),
    ('sod-installed', 'Sod, installed'),
    ('solar-panels-off-and-back', 'Solar panels off and back'),
    ('spa-service', 'Spa service'),
    ('spring-cleanup', 'Spring cleanup'),
    ('spring-or-fall-cleanup', 'Spring or fall cleanup'),
    ('sprinkler-head-replacement', 'Sprinkler head replacement'),
    ('stall-striping-per-stall', 'Stall striping, per stall'),
    ('standard-clean', 'Standard clean'),
    ('standing-seam-metal-roof', 'Standing-seam metal roof'),
    ('steep-roof-charge', 'Steep roof charge'),
    ('steep-slope-mowing', 'Steep slope mowing'),
    ('step-flashing', 'Step flashing'),
    ('sump-pump-install', 'Sump pump install'),
    ('tankless-water-heater-install', 'Tankless water heater install'),
    ('tar-and-chip-surface', 'Tar and chip surface'),
    ('tear-off-and-disposal', 'Tear-off and disposal'),
    ('tear-off-second-layer', 'Tear-off, second layer'),
    ('termite-bait-system-install', 'Termite bait system install'),
    ('termite-inspection', 'Termite inspection'),
    ('termite-monitoring-plan', 'Termite monitoring plan'),
    ('tile-line-cleaning', 'Tile line cleaning'),
    ('toilet-install', 'Toilet install'),
    ('trim-around-obstacles', 'Trim around obstacles'),
    ('trim-around-trees', 'Trim around trees'),
    ('trip-charge', 'Trip charge'),
    ('tv-wall-mount', 'TV wall mount'),
    ('two-stories-or-higher', 'Two stories or higher'),
    ('underground-wire-run', 'Underground wire run'),
    ('valley-flashing', 'Valley flashing'),
    ('variable-speed-pump-install', 'Variable-speed pump install'),
    ('vinyl-siding', 'Vinyl siding'),
    ('wall-flashing', 'Wall flashing'),
    ('wasp-and-hornet-nest-removal', 'Wasp and hornet nest removal'),
    ('water-heater-flush', 'Water heater flush'),
    ('water-heater-install-50-gal-electric', 'Water heater install, 50 gal electric'),
    ('water-heater-install-50-gal-gas', 'Water heater install, 50 gal gas'),
    ('weekly-clean', 'Weekly clean'),
    ('weekly-mow', 'Weekly mow'),
    ('weekly-pool-service-plan', 'Weekly pool service plan'),
    ('wheel-stops', 'Wheel stops'),
    ('whole-home-surge-protector', 'Whole-home surge protector'),
    ('wildlife-trapping-and-removal', 'Wildlife trapping and removal'),
    ('window-cleaning', 'Window cleaning')
  ) as p(key, name)
  where lower(p.name) = lower(trim(p_name))
  limit 1
$$;

create function private.fill_service_preset_keys() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.services s
  set preset_key = private.preset_service_key_for_name(s.name)
  where s.preset_key is null and private.preset_service_key_for_name(s.name) is not null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

select private.fill_service_preset_keys();

create function private.service_preset_key() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.preset_key is null then
    new.preset_key := private.preset_service_key_for_name(new.name);
  end if;
  return new;
end $$;

create trigger preset_key before insert or update of name on public.services
for each row execute function private.service_preset_key();

create index services_preset_key_idx on public.services (company_id, preset_key) where preset_key is not null;

revoke all on function private.preset_service_key_for_name(text), private.fill_service_preset_keys(), private.service_preset_key() from public;

notify pgrst, 'reload schema';
