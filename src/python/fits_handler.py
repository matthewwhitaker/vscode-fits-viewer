import sys
import json
import argparse
import numpy as np
import pandas as pd
from astropy.io import fits
from astropy.table import Table

# Helper to handle numpy types for JSON serialization
class NumpyEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, np.integer):
            return int(obj)
        elif isinstance(obj, np.floating):
            return float(obj)
        elif isinstance(obj, np.ndarray):
            return obj.tolist()
        return super(NumpyEncoder, self).default(obj)

def get_hdus(file_path):
    """Returns a summary of all HDUs in the file."""
    try:
        with fits.open(file_path) as hdul:
            info = []
            for i, hdu in enumerate(hdul):
                info.append({
                    "index": i,
                    "name": hdu.name,
                    "type": type(hdu).__name__,
                    "shape": str(hdu.shape) if hasattr(hdu, 'shape') else "N/A",
                    "is_table": isinstance(hdu, (fits.BinTableHDU, fits.TableHDU))
                })
            return {"status": "success", "data": info}
    except Exception as e:
        return {"status": "error", "message": str(e)}

def get_table_data(file_path, hdu_index):
    """Returns table data for a specific HDU."""
    try:
        with fits.open(file_path) as hdul:
            hdu = hdul[hdu_index]
            if not isinstance(hdu, (fits.BinTableHDU, fits.TableHDU)):
                return {"status": "error", "message": "Selected HDU is not a table."}
            
            t = Table(hdu.data)
            
            # 1. Limit rows for performance
            df = t.to_pandas().head(500)
            
            # 2. SANITIZE DATA: Replace NaN/Infinity to give valid JSON
            df = df.replace({np.nan: 'nan', np.inf: 'inf', -np.inf: '-inf'})
            
            # 3. Handle Endianness (Big Endian -> Little Endian)
            # FITS is often Big Endian; Pandas/JSON prefers Little Endian
            for col in df.columns:
                if df[col].dtype.byteorder == '>':
                    df[col] = df[col].astype(df[col].dtype.newbyteorder('<'))

            json_data = df.to_dict(orient="split")
            
            return {"status": "success", "data": json_data}
    except Exception as e:
        return {"status": "error", "message": str(e)}

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("file", help="Path to FITS file")
    parser.add_argument("--command", choices=["info", "table"], required=True)
    parser.add_argument("--hdu", type=int, default=0)
    
    args = parser.parse_args()
    
    result = {}
    if args.command == "info":
        result = get_hdus(args.file)
    elif args.command == "table":
        result = get_table_data(args.file, args.hdu)
        
    # ignore_nan=True isn't enough for valid JSON compliance in all parsers,
    # but our manual cleaning above handles it.
    print(json.dumps(result, cls=NumpyEncoder))