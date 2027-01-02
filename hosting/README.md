# Hosting Parcelis

Run commands from the repository root. Keep local environment files there so the host processes and Compose can share them.

| Deployment | Command |
| --- | --- |
| Development services | `docker compose -f hosting/docker/docker-compose-dev.yml up -d` |
| Modular deployment | `docker compose --env-file .env.production -f hosting/docker/docker-compose.yml up -d` |
| Single container | `docker compose --project-directory . -f hosting/docker/docker-compose-single-image.yml up -d` |

For production, configure the matching environment template first. See the [modular](https://docs.parcelis.dev/docs/deploy-with-docker-compose) and [single-container](https://docs.parcelis.dev/docs/deploy-with-docker-compose-single-image) deployment guides.

Build from the repository root with `docker build -f hosting/Dockerfile.app --target app .`. The same Dockerfile defines the worker and single-image targets. The proxy and standalone web builds have their own Dockerfiles under `proxy/` and `web/`.

Edit deployment files here. The root Compose wrapper and symbolic links support existing scripts and CI. Docker Hub descriptions live in [infra/docker/hub](../infra/docker/hub).
