# Load .env if it exists
ifneq (,$(wildcard .env))
include .env
export
endif

LOCAL_IMAGE := $(IMAGE_NAME):$(IMAGE_TAG)
REMOTE_IMAGE := $(DOCKER_USERNAME_TAG)/$(IMAGE_NAME):$(IMAGE_TAG)

.PHONY: login build tag push deploy clean delete-hub all

# Login Docker Hub
login:
	@echo "Make Logging in to Docker Hub..."
	@echo "$(DOCKER_TOKEN)" | docker login -u "$(DOCKER_USERNAME_LOGIN)" --password-stdin


# Build Image
build:
	@echo "Building image..."
	docker build -t $(LOCAL_IMAGE) .

# Tag Image
tag:
	@echo "Tagging image..."
	docker tag $(LOCAL_IMAGE) $(REMOTE_IMAGE)

# Push Image
push: build tag
	@echo "Pushing image..."
	docker push $(REMOTE_IMAGE)
