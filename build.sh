docker build -t fits-builder .
docker run --rm -v "$(pwd):/app" fits-builder