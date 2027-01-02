<p align="center">
  <img src="../../../assets/docker/hub/parcelis-wordmark-singleimage-dark.png" alt="Parcelis Single-Image" width="600" />
</p>

#### Parcelis (PAR-suhl-iss) is an open-source property management platform for landlords, small operators, and local property teams.

# Parcelis Single Image

`parcelis/parcelis` bundles the web app, API, worker, nginx, PostgreSQL 18, Redis 8, and MinIO. The [single-image Compose file](../../../hosting/docker/docker-compose-single-image.yml) runs the full stack in one container with a persistent volume. Save the [environment template](../../../.env.single-image.example) next to it as `.env.single-image` and set your public URL and SMTP settings.

```sh
docker compose -f docker-compose-single-image.yml up -d
```

See [Deploy with Single-Container Compose](https://docs.parcelis.dev/docs/deploy-with-docker-compose-single-image) for the environment settings and first-run setup.
