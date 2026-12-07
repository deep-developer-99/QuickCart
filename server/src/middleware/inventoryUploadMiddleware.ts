import multer from "multer";

const allowedExtensions = new Set([".csv", ".json"]);

const inventoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 8, fieldSize: 64 * 1024 },
  fileFilter: (_request, file, callback) => {
    const extension = file.originalname.slice(file.originalname.lastIndexOf(".")).toLowerCase();
    if (!allowedExtensions.has(extension)) {
      callback(new Error("Upload a CSV or JSON inventory file."));
      return;
    }
    callback(null, true);
  },
}).single("file");

export default inventoryUpload;
