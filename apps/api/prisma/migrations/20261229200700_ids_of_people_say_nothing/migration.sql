-- The ids of people made by the database client have inside the moment they were made. Those the API
-- gives from now on do not (newPersonId), and here everybody who was already in gets one like them.
-- Whatever points at a person follows: each of those foreign keys is ON UPDATE CASCADE.
--
-- A token from before names the old id, so it stops being good. All of them do with this version.
UPDATE "User" SET "id" = 'c' || substr(md5(gen_random_uuid()::text), 1, 24);
