import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_item_crud(client: AsyncClient) -> None:
    response = await client.post(
        "/api/v1/items", json={"name": "First item", "description": "Created by API"}
    )
    assert response.status_code == 201
    assert response.json()["code"] == 0
    item = response.json()["data"]
    assert item["name"] == "First item"
    assert item["id"] > 0

    response = await client.get("/api/v1/items", params={"page": 1, "page_size": 10})
    assert response.status_code == 200
    assert response.json()["data"]["total"] == 1

    response = await client.get(f"/api/v1/items/{item['id']}")
    assert response.status_code == 200
    assert response.json()["data"]["description"] == "Created by API"

    response = await client.patch(
        f"/api/v1/items/{item['id']}", json={"description": "Updated by API"}
    )
    assert response.status_code == 200
    assert response.json()["data"]["description"] == "Updated by API"

    response = await client.delete(f"/api/v1/items/{item['id']}")
    assert response.status_code == 200
    assert response.json()["data"] is None

    response = await client.get(f"/api/v1/items/{item['id']}")
    assert response.status_code == 404
    assert response.json()["code"] == 404
    assert "ITEM_NOT_FOUND" in response.json()["message"]


@pytest.mark.asyncio
async def test_validation_uses_envelope(client: AsyncClient) -> None:
    response = await client.post("/api/v1/items", json={"name": ""})
    assert response.status_code == 422
    assert response.json()["code"] == 422
    assert "VALIDATION_ERROR" in response.json()["message"]
    assert response.json()["data"][0]["field"] == "name"


@pytest.mark.asyncio
async def test_update_rejects_null_name(client: AsyncClient) -> None:
    created = await client.post("/api/v1/items", json={"name": "Valid name"})
    response = await client.patch(
        f"/api/v1/items/{created.json()['data']['id']}", json={"name": None}
    )
    assert response.status_code == 422
    assert response.json()["code"] == 422
    assert "Name cannot be null" in response.json()["data"][0]["message"]
    unchanged = await client.get(f"/api/v1/items/{created.json()['data']['id']}")
    assert unchanged.json()["data"]["name"] == "Valid name"


@pytest.mark.asyncio
async def test_error_responses_are_in_openapi(client: AsyncClient) -> None:
    response = await client.get("/openapi.json")
    operation = response.json()["paths"]["/api/v1/items"]["post"]
    validation_schema = operation["responses"]["422"]["content"]["application/json"]["schema"]
    assert validation_schema["$ref"] == "#/components/schemas/Response_list_ErrorDetail__"
    assert operation["responses"]["500"]["content"]["application/json"]["schema"]["$ref"]


@pytest.mark.asyncio
async def test_health_envelope(client: AsyncClient) -> None:
    response = await client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["code"] == 0
    assert response.json()["data"]["database"] == "up"
    assert response.json()["data"]["redis"] in {"up", "down"}
    assert response.json()["data"]["queue"] in {"up", "down"}
