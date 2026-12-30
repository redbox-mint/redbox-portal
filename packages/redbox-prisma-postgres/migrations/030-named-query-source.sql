-- A missing source denotes a legacy database query.
ALTER TABLE redbox.namedquery
  ADD COLUMN source text CHECK (source IN ('database', 'graphql')),
  ADD COLUMN description text,
  ADD COLUMN graphql text;
