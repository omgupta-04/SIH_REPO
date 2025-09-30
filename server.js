const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const path = require('path');

const app = express();
const PORT = 3000;

// Simple utility to make requests with better error handling
const makeHttpRequest = async (url, options = {}) => {
    console.log(`🌐 Making request to: ${url}`);
    
    try {
        const response = await fetch(url, {
            ...options,
            timeout: 30000 // 30 second timeout
        });
        
        console.log(`📡 Response: ${response.status} ${response.statusText}`);
        return response;
        
    } catch (error) {
        console.error(`❌ Request failed: ${error.message}`);
        console.error(`❌ Error details:`, error);
        throw error;
    }
};

// Your actual WHO ICD-11 credentials
const CLIENT_ID = "e6ddba9e-fc7e-4bc4-b447-ccd40ec7b06b_4964fb99-9d00-43d7-8219-e1b288b728d1";
const CLIENT_SECRET = "GlqdJLFHrCr8RMLwaueIgZczcofq5IGwt0sp6yHpdhs=";
const TOKEN_ENDPOINT = "https://icdaccessmanagement.who.int/connect/token";

// Enable CORS for all routes
app.use(cors());

// Parse JSON requests
app.use(express.json());

// Serve static files
app.use(express.static('.'));

// Token caching
let tokenCache = {
    token: null,
    expires: null
};

// Utility function to clean text
function cleanText(text) {
    if (!text) return '';
    
    // Remove HTML tags and entities
    text = text.replace(/<[^>]*>/g, '');
    
    // Remove specific unwanted patterns
    text = text.replace(/em classfound/gi, '');
    text = text.replace(/em class="[^"]*"/gi, '');
    text = text.replace(/\bem\s+/gi, '');
    text = text.replace(/\s+em\b/gi, '');
    
    // Remove HTML entities
    text = text.replace(/&[a-zA-Z0-9#]+;/g, '');
    
    // Remove extra whitespace and normalize
    text = text.replace(/\s+/g, ' ').trim();
    
    // Remove any remaining weird characters but keep medical terms
    text = text.replace(/[^\w\s\-\.\(\)\[\],:;]/g, '');
    
    return text.trim();
}

// Test endpoint to check if server is working
app.get('/api/test', (req, res) => {
    res.json({ status: 'ok', message: 'Server is working!' });
});

// Endpoint to get ICD-11 access token
app.post('/api/token', async (req, res) => {
    try {
        console.log('🔑 Token request received');
        
        // Check if we have a valid cached token
        if (tokenCache.token && tokenCache.expires && Date.now() < tokenCache.expires) {
            console.log('✅ Returning cached token');
            return res.json({ access_token: tokenCache.token });
        }

        console.log('🔄 Requesting new token from WHO...');

        // Prepare form data for token request
        const params = new URLSearchParams();
        params.append('grant_type', 'client_credentials');
        params.append('client_id', CLIENT_ID);
        params.append('client_secret', CLIENT_SECRET);
        params.append('scope', 'icdapi_access');

        console.log('📤 Sending token request...');
        
        const response = await makeHttpRequest(TOKEN_ENDPOINT, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: params.toString()
        });

        if (!response.ok) {
            throw new Error(`Token request failed: ${response.status} ${response.statusText}`);
        }

        const data = await response.json();
        console.log('✅ Token response received');
        
        // Cache the token (WHO tokens typically expire in 1 hour)
        tokenCache.token = data.access_token;
        tokenCache.expires = Date.now() + (data.expires_in - 60) * 1000; // Expire 1 minute early
        
        console.log('✅ New token cached successfully');
        res.json({ access_token: data.access_token });
        
    } catch (error) {
        console.error('💥 Token error:', error.message);
        console.error('💥 Full error:', error);
        
        // Check if we have any cached token, even if expired
        if (tokenCache.token) {
            console.log('⚠️ Using expired cached token as fallback');
            return res.json({ access_token: tokenCache.token });
        }
        
        res.status(500).json({ 
            error: 'Failed to get access token',
            message: error.message,
            details: error.stack
        });
    }
});

// Simplified search endpoint
app.get('/api/search', async (req, res) => {
    try {
        const query = req.query.q;
        
        if (!query) {
            return res.status(400).json({ error: 'Query parameter q is required' });
        }

        console.log(`🔍 Search request: "${query}"`);

        // Get access token
        console.log('🔑 Getting access token...');
        const tokenResponse = await makeHttpRequest(`http://localhost:${PORT}/api/token`, {
            method: 'POST'
        });
        
        if (!tokenResponse.ok) {
            throw new Error(`Failed to get token: ${tokenResponse.status}`);
        }
        
        const tokenData = await tokenResponse.json();
        
        if (!tokenData.access_token) {
            throw new Error('No access token received');
        }

        console.log(`🔍 Starting search for: "${query}"`);

        // Try different search strategies
        let searchData = null;
        
        // Strategy 1: Standard MMS search
        try {
            const searchUrl = `https://id.who.int/icd/release/11/2025-01/mms/search?q=${encodeURIComponent(query)}&useFlexisearch=true&includeKeywordResult=true`;
            console.log('🔍 Trying MMS search...');
            
            const searchResponse = await makeHttpRequest(searchUrl, {
                headers: {
                    'Authorization': `Bearer ${tokenData.access_token}`,
                    'Accept': 'application/json',
                    'Accept-Language': 'en',
                    'API-Version': 'v2'
                }
            });

            if (searchResponse.ok) {
                searchData = await searchResponse.json();
                console.log('✅ MMS search results:', searchData.destinationEntities?.length || 0, 'entities found');
            } else {
                console.log('❌ MMS search failed:', searchResponse.status, searchResponse.statusText);
            }
        } catch (mmsError) {
            console.log('❌ MMS search error:', mmsError.message);
        }

        // Strategy 2: Traditional Medicine search if no results
        if (!searchData?.destinationEntities?.length) {
            try {
                const tm2Uri = 'http://id.who.int/icd/entity/718687701'; // TM2 root URI
                const tmSearchUrl = `https://id.who.int/icd/release/11/2025-01/mms/search?q=${encodeURIComponent(query)}&useFlexisearch=true&subtreesFilter=${encodeURIComponent(tm2Uri)}&includeKeywordResult=true`;
                console.log('🌿 Trying Traditional Medicine search...');
                
                const tmResponse = await makeHttpRequest(tmSearchUrl, {
                    headers: {
                        'Authorization': `Bearer ${tokenData.access_token}`,
                        'Accept': 'application/json',
                        'Accept-Language': 'en',
                        'API-Version': 'v2'
                    }
                });

                if (tmResponse.ok) {
                    const tmData = await tmResponse.json();
                    console.log('✅ TM search results:', tmData.destinationEntities?.length || 0, 'entities found');
                    if (tmData?.destinationEntities?.length) {
                        searchData = tmData;
                    }
                } else {
                    console.log('❌ TM search failed:', tmResponse.status);
                }
            } catch (tmError) {
                console.log('❌ TM search error:', tmError.message);
            }
        }

        // Strategy 3: Foundation search if still no results
        if (!searchData?.destinationEntities?.length) {
            try {
                const foundationUrl = `https://id.who.int/icd/release/11/2025-01/foundation/search?q=${encodeURIComponent(query)}&useFlexisearch=true`;
                console.log('🔍 Trying Foundation search...');
                
                const foundationResponse = await makeHttpRequest(foundationUrl, {
                    headers: {
                        'Authorization': `Bearer ${tokenData.access_token}`,
                        'Accept': 'application/json',
                        'Accept-Language': 'en',
                        'API-Version': 'v2'
                    }
                });

                if (foundationResponse.ok) {
                    const foundationData = await foundationResponse.json();
                    console.log('✅ Foundation search results:', foundationData.destinationEntities?.length || 0, 'entities found');
                    if (foundationData?.destinationEntities?.length) {
                        searchData = foundationData;
                    }
                }
            } catch (foundationError) {
                console.log('❌ Foundation search error:', foundationError.message);
            }
        }

        // Return results
        if (!searchData || !searchData.destinationEntities || searchData.destinationEntities.length === 0) {
            console.log('📭 No results found');
            return res.json({
                destinationEntities: [],
                message: `No results found for "${query}". The term might not be in the WHO ICD-11 database or there might be connectivity issues.`
            });
        }
        
        // Clean up the response data
        searchData.destinationEntities = searchData.destinationEntities.map(entity => {
            return {
                ...entity,
                title: cleanText(entity.title || ''),
                label: cleanText(entity.label || ''),
                definition: cleanText(entity.definition || ''),
                theCode: cleanText(entity.theCode || ''),
                code: cleanText(entity.code || '')
            };
        });
        
        console.log(`✅ Search completed! Returning ${searchData.destinationEntities.length} results`);
        res.json(searchData);
        
    } catch (error) {
        console.error('💥 Search endpoint error:', error.message);
        console.error('💥 Full search error:', error);
        res.status(500).json({ 
            error: 'Search failed',
            message: error.message,
            details: error.stack
        });
    }
});

// Describe endpoint
app.get('/api/describe', async (req, res) => {
    try {
        const code = req.query.code;
        const uri = req.query.uri;
        
        if (!code && !uri) {
            return res.status(400).json({ error: 'Code or URI parameter required' });
        }

        console.log(`📋 Describe request: code="${code}", uri="${uri}"`);

        // Get token
        const tokenResponse = await makeHttpRequest(`http://localhost:${PORT}/api/token`, {
            method: 'POST'
        });
        
        const tokenData = await tokenResponse.json();
        
        if (!tokenData.access_token) {
            throw new Error('Failed to get access token');
        }

        // Build describe URL
        let describeUrl = 'https://id.who.int/icd/release/11/2025-01/mms/describe?';
        const params = new URLSearchParams();
        
        if (code) params.append('code', code);
        if (uri) params.append('uri', uri);
        
        describeUrl += params.toString();
        console.log('📋 Describe URL:', describeUrl);

        const describeResponse = await makeHttpRequest(describeUrl, {
            headers: {
                'Authorization': `Bearer ${tokenData.access_token}`,
                'Accept': 'application/json',
                'Accept-Language': 'en',
                'API-Version': 'v2'
            }
        });

        if (!describeResponse.ok) {
            if (describeResponse.status === 404) {
                return res.status(404).json({ error: 'Code not found in ICD-11' });
            }
            throw new Error(`Describe request failed: ${describeResponse.status} ${describeResponse.statusText}`);
        }

        const describeData = await describeResponse.json();
        console.log('✅ Describe successful');
        
        // Clean up the response data
        if (describeData.title) describeData.title = cleanText(describeData.title);
        if (describeData.definition) describeData.definition = cleanText(describeData.definition);
        
        res.json(describeData);
        
    } catch (error) {
        console.error('💥 Describe error:', error.message);
        res.status(500).json({ 
            error: 'Describe failed',
            message: error.message
        });
    }
});

// Serve the main page
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Start server
app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`📍 Open your browser to http://localhost:${PORT} to use the application`);
    console.log(`🌐 Available endpoints:`);
    console.log(`   - GET /api/test - Test if server is working`);
    console.log(`   - POST /api/token - Get WHO ICD-11 access token`);
    console.log(`   - GET /api/search?q=<query> - Search ICD-11 codes`);
    console.log(`   - GET /api/describe?code=<code> - Get detailed code information`);
    console.log(`🔧 Simplified with better error handling and debugging`);
});