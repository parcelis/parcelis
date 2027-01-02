group "default" {
  targets = ["app", "worker", "single-image", "proxy"]
}

target "base" {
  context = "."
  dockerfile = "hosting/docker/Dockerfile.app"
}

target "app" {
  inherits = ["base"]
  target = "app"
  tags = ["parcelis/apps:ci"]
}

target "worker" {
  inherits = ["base"]
  target = "worker"
  tags = ["parcelis/worker:ci"]
}

target "single-image" {
  inherits = ["base"]
  target = "single-image"
  tags = ["parcelis/parcelis:ci"]
}

target "proxy" {
  context = "."
  dockerfile = "hosting/docker/proxy/Dockerfile"
  target = "proxy"
  tags = ["parcelis/proxy:ci"]
}
