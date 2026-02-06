import express from "express";
import mysql from "mysql2";
import multer from "multer";
import path from "path";
import cors from "cors";
import fs from "fs";
import axios from "axios";
import { Parser } from "json2csv";

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use("/uploads", express.static("uploads"));

/* =========================
   MYSQL CONNECTION
========================= */
const db = mysql.createConnection({
  host: "localhost",
  user: "root",
  password: "",
  database: "firealertdb",
});

db.connect((err) => {
  if (err) {
    console.error("❌ Database connection failed:", err);
    return;
  }
  console.log("✅ Connected to MySQL Database");
});

/* =========================
   TABLE CREATION
========================= */
db.query(`
CREATE TABLE IF NOT EXISTS fire_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255),
  lon DOUBLE,
  lat DOUBLE,
  message TEXT,
  files TEXT,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

db.query(`
CREATE TABLE IF NOT EXISTS admin_fire_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255),
  lon DOUBLE,
  lat DOUBLE,
  message TEXT,
  severity VARCHAR(20),
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

db.query(`
CREATE TABLE IF NOT EXISTS severe_conditions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  lat DOUBLE,
  lon DOUBLE,
  temp DOUBLE,
  humidity DOUBLE,
  wind DOUBLE,
  air_quality VARCHAR(50),
  severity VARCHAR(20),
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

/* =========================
   WEATHER CONFIG (BACKEND)
========================= */
const WEATHER_API_KEY = "090ffdd8e5090f14b18b3a5b144887fc";

const ADDIS_BBOX = {
  minLon: 38.70,
  minLat: 8.91,
  maxLon: 38.85,
  maxLat: 9.07,
};

// ~100m grid
const STEP = 0.0007;

/* =========================
   WEATHER FETCH FUNCTION
========================= */
async function fetchWeather(lat, lon) {
  const url = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${WEATHER_API_KEY}`;
  const res = await axios.get(url);

  return {
    temp: res.data.main.temp,
    humidity: res.data.main.humidity,
    wind: res.data.wind.speed,
    air_quality: res.data.weather?.[0]?.main || "unknown",
  };
}

/* =========================
   BACKGROUND WEATHER JOB
========================= */
async function collectBackendWeather() {
  console.log("🌦️ Backend weather collection started...");

  for (let lat = ADDIS_BBOX.minLat; lat <= ADDIS_BBOX.maxLat; lat += STEP) {
    for (let lon = ADDIS_BBOX.minLon; lon <= ADDIS_BBOX.maxLon; lon += STEP) {
      try {
        const w = await fetchWeather(lat, lon);

        let severity = "green";
        if (w.temp > 35 || w.wind > 8 || w.humidity < 20) severity = "red";
        else if (w.temp > 28 || w.wind > 5 || w.humidity < 30)
          severity = "yellow";

        db.query(
          `INSERT INTO severe_conditions
           (lat, lon, temp, humidity, wind, air_quality, severity)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [lat, lon, w.temp, w.humidity, w.wind, w.air_quality, severity]
        );
      } catch (err) {
        console.error("Weather fetch failed:", err.message);
      }
    }
  }
}

// run every 10 minutes
setInterval(collectBackendWeather, 10 * 60 * 1000);
// run once on start
collectBackendWeather();

/* =========================
   MULTER SETUP
========================= */
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!fs.existsSync("uploads")) fs.mkdirSync("uploads");
    cb(null, "uploads");
  },
  filename: (req, file, cb) =>
    cb(null, Date.now() + path.extname(file.originalname)),
});
const upload = multer({ storage });

/* =========================
   USER FIRE REPORTS
========================= */
app.post("/api/reports", upload.array("files"), (req, res) => {
  const { name, lat, lon, message } = req.body;
  const files = req.files?.map((f) => `/uploads/${f.filename}`).join(",") || "";

  db.query(
    `INSERT INTO fire_reports (name, lon, lat, message, files)
     VALUES (?, ?, ?, ?, ?)`,
    [name, lon, lat, message, files],
    (err, result) => {
      if (err) return res.status(500).json(err);
      res.json({ success: true, id: result.insertId });
    }
  );
});

/* =========================
   ADMIN REPORTS
========================= */
app.post("/api/admin-reports", (req, res) => {
  const { name, lat, lon, message, severity } = req.body;

  db.query(
    `INSERT INTO admin_fire_reports (name, lon, lat, message, severity)
     VALUES (?, ?, ?, ?, ?)`,
    [name, lon, lat, message, severity],
    (err, result) => {
      if (err) return res.status(500).json(err);
      res.json({ success: true, id: result.insertId });
    }
  );
});

/* =========================
   SEVERE CONDITION (FRONTEND)
========================= */
app.post("/api/severe-condition", (req, res) => {
  const { lat, lon, temp, humidity, wind, air_quality, severity } = req.body;

  db.query(
    `INSERT INTO severe_conditions
     (lat, lon, temp, humidity, wind, air_quality, severity)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [lat, lon, temp, humidity, wind, air_quality, severity || "AUTO"],
    (err, result) => {
      if (err) return res.status(500).json(err);
      res.json({ success: true, id: result.insertId });
    }
  );
});

// alias for existing frontend call
app.post("/severe-condition", (req, res) => {
  const { lat, lon } = req.body;
  if (!lat || !lon) return res.status(400).json({ error: "lat/lon required" });

  db.query(
    `INSERT INTO severe_conditions (lat, lon, severity)
     VALUES (?, ?, 'AUTO')`,
    [lat, lon],
    () => res.json({ success: true })
  );
});

/* =========================
   FETCH ROUTES
========================= */
app.get("/api/reports/recent", (req, res) => {
  db.query(
    `SELECT * FROM fire_reports
     WHERE timestamp >= NOW() - INTERVAL 1 HOUR`,
    (err, results) => {
      if (err) return res.status(500).json(err);
      res.json(results);
    }
  );
});

app.get("/api/severe-conditions/48h", (req, res) => {
  db.query(
    `SELECT * FROM severe_conditions
     WHERE timestamp >= NOW() - INTERVAL 2 DAY`,
    (err, results) => {
      if (err) return res.status(500).json(err);
      res.json(results);
    }
  );
});

/* =========================
   EXPORTS
========================= */
app.get("/api/reports/export/csv", (req, res) => {
  db.query("SELECT * FROM fire_reports", (err, results) => {
    const parser = new Parser();
    const csv = parser.parse(results);
    res.header("Content-Type", "text/csv");
    res.attachment("fire_reports.csv");
    res.send(csv);
  });
});

/* =========================
   START SERVER
========================= */
const PORT = 5000;
app.listen(PORT, () =>
  console.log(`🚀 Server running at http://localhost:${PORT}`)
);
