#!/usr/bin/env python3
"""Check the pinned PostgreSQL image identity across Docker image stores."""

import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "operator_postgres_contract", Path(__file__).with_name("operator-postgres-contract.py")
)
contract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(contract)


class PinnedImageTests(unittest.TestCase):
    def test_accepts_both_pinned_ids_for_amd64(self):
        for image_id in (contract.IMAGE_ID, contract.IMAGE.rsplit("@", 1)[1]):
            with self.subTest(image_id=image_id), patch.object(
                contract, "docker", return_value=(0, f"{image_id} linux/amd64")
            ):
                contract.verify_pinned_postgres_image()

    def test_rejects_other_ids_and_platforms(self):
        for inspection in (
            f"sha256:{'0' * 64} linux/amd64",
            f"{contract.IMAGE_ID} linux/arm64",
            f"{contract.IMAGE_ID} windows/amd64",
            contract.IMAGE_ID,
        ):
            with self.subTest(inspection=inspection), patch.object(
                contract, "docker", return_value=(0, inspection)
            ):
                with self.assertRaises(contract.ContractFailure):
                    contract.verify_pinned_postgres_image()


if __name__ == "__main__":
    unittest.main()
