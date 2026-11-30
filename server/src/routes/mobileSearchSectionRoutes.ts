import { Router } from "express";
import { getPublicMobileSearchSectionsController } from "../controllers/mobileSearchSectionController";
const router = Router();
router.get("/", getPublicMobileSearchSectionsController);
export default router;
