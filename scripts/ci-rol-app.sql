-- Rol de la API en el CI: lee y escribe datos, pero no es dueño de las tablas (igual que en Neon).
CREATE ROLE fasttrack_app LOGIN PASSWORD 'app';
GRANT CONNECT ON DATABASE test TO fasttrack_app;
GRANT USAGE ON SCHEMA public TO fasttrack_app;
ALTER DEFAULT PRIVILEGES FOR ROLE test IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fasttrack_app;
ALTER DEFAULT PRIVILEGES FOR ROLE test IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO fasttrack_app;
-- Rol del Worker de Cloudflare: solo inserta eventos del webhook (la migración 0012 le da el permiso).
CREATE ROLE fasttrack_edge LOGIN PASSWORD 'edge';
GRANT CONNECT ON DATABASE test TO fasttrack_edge;
