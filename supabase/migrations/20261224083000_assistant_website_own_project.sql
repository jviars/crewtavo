-- A website is a project of its own, apart from the board its design came from: the board stays a
-- place to design anything, and building the site no longer turns it into one. The website remembers
-- which board that was. A website built before this keeps its designs and its pages in one project.
--
-- The pair with the company keeps the link inside one business, and deleting the board leaves the
-- website as it is.
alter table public.assistant_projects
  add column design_project_id uuid,
  add constraint assistant_projects_design_project_id_fkey
    foreign key (company_id, design_project_id) references public.assistant_projects (company_id, id) on delete set null (design_project_id);

create index assistant_projects_design_idx on public.assistant_projects (design_project_id) where design_project_id is not null;

comment on column public.assistant_projects.design_project_id is 'The board a website was designed on, when the website is a project of its own.';

notify pgrst, 'reload schema';
