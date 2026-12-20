sudo docker exec neco-local-db pg_dump \
  -U postgres -d postgres \
  --schema=public \
  --no-owner \
  --no-privileges \
  > local-db/backup.sql